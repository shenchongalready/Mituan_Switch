import { useState, useEffect, type ReactNode, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { canConnect, toolNames, tools } from "./policy";

interface Pool {
  title: string;
  plan_id?: string;
  pool_type: string;
  allowed_models: string[];
  authorized: boolean;
  used_quota: number;
  total_quota: number;
  status: string;
}
interface Bill {
  used_quota: number;
  total_quota: number;
  details_unavailable: boolean;
  models?: { model: string; quota: number; count: number }[];
  days?: { start: number; quota: number }[];
  unattributed_quota: number;
  over_attributed_quota: number;
}
type Session = {
  state:
    | "signed_out"
    | "signed_in"
    | "verification_required"
    | "offline"
    | "expired"
    | "account_disabled";
  username?: string;
  setup?: string[];
};
function call<T>(action: string, args: Record<string, unknown> = {}) {
  return invoke<T>("mituan_account", { action, args });
}
const units = (n: number) => n.toLocaleString("zh-CN");
const messages: Partial<Record<Session["state"], string>> = {
  expired: "登录已过期，请使用原账号重新登录，或先退出再换号。",
  offline: "暂时无法连接米团，请稍后重试。",
  account_disabled: "账号已停用，请联系管理员。",
};
function Charges({ bill }: { bill: Bill }) {
  return (
    <div className="mt-4 space-y-3">
      <p className="text-xl font-semibold tabular-nums">
        {units(bill.used_quota)}{" "}
        <span className="text-sm font-normal text-fg-2">额度单位</span>
      </p>
      {bill.details_unavailable ? (
        <p>明细暂不可用，以上为账本总额。</p>
      ) : (
        <>
          <table className="w-full text-left tabular-nums">
            <thead className="text-fg-2">
              <tr>
                <th>模型</th>
                <th>请求</th>
                <th className="text-right">已扣额度</th>
              </tr>
            </thead>
            <tbody>
              {bill.models?.map((m) => (
                <tr className="border-t border-border" key={m.model}>
                  <td className="py-2">{m.model}</td>
                  <td>{units(m.count)}</td>
                  <td className="text-right">{units(m.quota)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {bill.unattributed_quota > 0 && (
            <p>暂未归到模型的额度 {units(bill.unattributed_quota)}</p>
          )}
          {bill.over_attributed_quota > 0 && (
            <p>
              明细比账本总额多 {units(bill.over_attributed_quota)}，以总额为准。
            </p>
          )}
          <details>
            <summary className="cursor-pointer text-action-text">
              每日扣费（北京时间）
            </summary>
            {bill.days?.map((d) => (
              <div key={d.start} className="flex justify-between py-1">
                <span>
                  {new Date(d.start * 1000).toLocaleDateString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                  })}
                </span>
                {units(d.quota)}
              </div>
            ))}
          </details>
        </>
      )}
    </div>
  );
}
export function Account({ billing = false }: { billing?: boolean }) {
  const cache = useQueryClient();
  const [session, setSession] = useState<Session>();
  const [pools, setPools] = useState<Pool[]>([]);
  const [bills, setBills] = useState<Record<string, Bill>>({});
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [disableTokens, setDisableTokens] = useState(true);
  const refreshCards = async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["providers"] }),
      cache.invalidateQueries({ queryKey: ["opencodeLiveProviderIds"] }),
      invoke("update_tray_menu").catch(() => false),
    ]);
  };
  const refresh = async () => {
    setPools([]);
    setBills({});
    const rows = await call<Pool[]>("pools");
    setPools(rows);
    if (billing)
      for (const p of rows)
        if (p.plan_id) {
          const plan = p.plan_id;
          const b = await call<Bill>("usage", { plan });
          setBills((prev) => ({ ...prev, [plan]: b }));
        }
  };
  const task = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const change = async (action: string, args?: Record<string, unknown>) => {
    const s = await call<Session>(action, args);
    setSession(s);
    if (s.state === "signed_in") {
      if (s.setup?.length) await refreshCards();
      await refresh();
    }
  };
  const reload = () => task(() => change("restore"));
  useEffect(() => {
    void reload();
  }, []);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    e.currentTarget.reset();
    void task(() =>
      change(
        f.has("code") ? "verify" : "login",
        Object.fromEntries(f.entries()),
      ),
    );
  };
  const logout = () =>
    task(async () => {
      const r = await call<{ remote: string }>("logout", {
        disableTokens,
      }).finally(refreshCards);
      setPools([]);
      setBills({});
      setSession({ state: "signed_out" });
      setConfirm(false);
      cache.clear();
      setNotice(
        r.remote === "unconfirmed"
          ? "本机已退出。服务器未确认，请到网页登录设备里撤销会话。"
          : disableTokens
            ? "已退出，本机绑定的设备令牌均已停用。"
            : "已退出，未要求停用设备令牌。请妥善保管旧备份。",
      );
    });
  const signed = session?.state === "signed_in";
  const verify = session?.state === "verification_required";
  return (
    <div className="h-full overflow-y-auto p-6 text-sm text-fg-1">
      <div className="mx-auto max-w-3xl space-y-5">
        <header className="flex items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">
            {billing ? "米团账本" : "米团账号"}
          </h1>
          <Button variant="outline" disabled={busy} onClick={reload}>
            {busy ? "读取中…" : "刷新"}
          </Button>
        </header>
        {error && (
          <p role="alert" className="text-red-500">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-lg bg-surface p-3">
            {notice}
          </p>
        )}
        {session && messages[session.state] && <p>{messages[session.state]}</p>}
        {!signed && billing && (
          <p>请先在「米团账号」登录。离线时不显示推算金额。</p>
        )}
        {!billing &&
          session &&
          !signed &&
          session.state !== "offline" &&
          session.state !== "account_disabled" && (
            <form className="max-w-sm space-y-4" onSubmit={submit}>
              {!verify && (
                <aside className="space-y-2 rounded-lg bg-surface p-3 text-fg-2">
                  <h2 className="font-semibold text-fg-1">第一次使用</h2>
                  <p>
                    首次登录会为已安装的工具申请设备令牌并添加可用号池。请先关闭工具，避免同时修改配置。
                  </p>
                  <p>
                    Codex 默认直连 GPT，Claude Code 默认直连 MiniMax。OpenCode
                    添加两个池，不改默认模型。
                  </p>
                  <p>
                    正在路由、聚合或无法识别原配置时，请手动选择。之后登录不会自动切换。
                  </p>
                </aside>
              )}
              {verify ? (
                <Input
                  name="code"
                  placeholder="两步验证码"
                  required
                  autoComplete="one-time-code"
                />
              ) : (
                <>
                  <Input
                    name="username"
                    placeholder="用户名或邮箱"
                    autoComplete="username"
                    required
                  />
                  <Input
                    name="password"
                    type="password"
                    placeholder="密码"
                    autoComplete="current-password"
                    required
                  />
                </>
              )}
              <Button disabled={busy} type="submit">
                {verify ? "验证" : "登录米团"}
              </Button>
              {verify && (
                <Button
                  variant="outline"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    task(async () => {
                      await call("cancel");
                      await change("restore");
                    })
                  }
                >
                  取消
                </Button>
              )}
            </form>
          )}
        {signed && (
          <>
            {!billing && session.setup?.length ? (
              <section
                role="status"
                className="space-y-2 rounded-xl border border-border p-4"
              >
                <h2 className="font-semibold">已登录 · 首次加载结果</h2>
                {session.setup.map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
                <p className="font-medium">
                  配置生效前，请完全退出并重开已接入的工具。
                </p>
              </section>
            ) : null}
            <div className="text-fg-2">
              {session.username} ·{" "}
              {billing
                ? "当前周期，包含此账号所有设备。费用以米团账本为准。"
                : "「添加或刷新」会核验或创建设备令牌。需要调整时，到工具页选择卡片和连接模式。"}
            </div>
            {!busy && !pools.length && <p>暂无可用号池。</p>}
            {pools.map((p, i) => (
              <section
                key={p.plan_id || i}
                className="rounded-xl border border-border bg-surface p-5"
              >
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold">{p.title}</h2>
                  <span className="text-fg-2">
                    {units(p.used_quota)} /{" "}
                    {p.total_quota > 0 ? units(p.total_quota) : "不限额"}
                  </span>
                </div>
                {billing ? (
                  p.plan_id && bills[p.plan_id] ? (
                    <Charges bill={bills[p.plan_id]} />
                  ) : (
                    <p>暂无账单明细</p>
                  )
                ) : p.authorized && p.plan_id && p.allowed_models.length > 0 ? (
                  <>
                    <p className="my-3 text-fg-2">
                      默认模型 {p.allowed_models[0]} · {p.allowed_models.length}{" "}
                      个模型
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {tools.map((app) => (
                        <Button
                          key={app}
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            task(async () => {
                              await call("add", {
                                plan: p.plan_id,
                                app,
                                models: p.allowed_models,
                              });
                              await refreshCards();
                              setNotice(
                                toolNames[app] +
                                  " 卡片已就绪，请到工具页选择。",
                              );
                            })
                          }
                        >
                          添加或刷新 {toolNames[app]}
                          {canConnect(app, p.pool_type, "direct")
                            ? ""
                            : "（仅路由或聚合）"}
                        </Button>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="mt-2 text-fg-2">
                    仅显示额度，当前授权或默认模型不可用。
                  </p>
                )}
              </section>
            ))}
          </>
        )}
        {!billing &&
          session &&
          !verify &&
          session.state !== "signed_out" &&
          (confirm ? (
            <div className="space-y-3">
              <p>
                请先关闭正在写入配置的工具。退出会切回原配置，移除本账号的米团卡片。
              </p>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={disableTokens}
                  disabled={busy}
                  onChange={(e) => setDisableTokens(e.currentTarget.checked)}
                />
                同时停用本机绑定的设备令牌
              </label>
              <p className="text-sm text-fg-2">
                备份和导出文件可能留有明文 Key。
                {disableTokens
                  ? "停用后旧 Key 将失效，下次添加卡片时会申请新令牌。"
                  : "取消停用会让旧 Key 继续可用。"}
              </p>
              <Button disabled={busy} onClick={logout}>
                确认退出
              </Button>{" "}
              <Button
                disabled={busy}
                variant="outline"
                onClick={() => setConfirm(false)}
              >
                取消
              </Button>
            </div>
          ) : (
            <Button
              disabled={busy}
              variant="outline"
              onClick={() => {
                setDisableTokens(true);
                setConfirm(true);
              }}
            >
              退出米团账号
            </Button>
          ))}
      </div>
    </div>
  );
}
export function Usage({ children }: { children: ReactNode }) {
  const [local, setLocal] = useState(false);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex gap-2 border-b border-border px-5 py-2">
        <Button
          variant={local ? "ghost" : "outline"}
          onClick={() => setLocal(false)}
        >
          米团账本
        </Button>
        <Button
          variant={local ? "outline" : "ghost"}
          onClick={() => setLocal(true)}
        >
          本机统计
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        {local ? (
          <div className="flex h-full min-h-0 flex-col">
            <p className="px-5 py-2 text-sm text-fg-2">
              本机金额按官方标价估算，受本地价格和倍率影响。实际扣费请看米团账本。
            </p>
            <div className="min-h-0 flex-1">{children}</div>
          </div>
        ) : (
          <Account billing />
        )}
      </div>
    </div>
  );
}
