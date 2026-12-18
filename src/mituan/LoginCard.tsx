import { useState, type FormEvent } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import mituanLogo from "@/assets/icons/logo.svg";
import { CardChipBadge } from "@/components/providers/ProviderCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import type { FriendlyError } from "./errors";
import type { Session } from "./types";

interface LoginCardProps {
  session?: Session;
  busy: boolean;
  error: FriendlyError | null;
  notice: string;
  onLogin: (username: string, password: string) => void;
  onVerify: (code: string) => void;
  onCancelVerify: () => void;
  onReload: () => void;
  onOpenLogout: () => void;
}

export function LoginCard({
  session,
  busy,
  error,
  notice,
  onLogin,
  onVerify,
  onCancelVerify,
  onReload,
  onOpenLogout,
}: LoginCardProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");

  const state = session?.state;
  const initialLoading = !session && busy;
  const isVerify = state === "verification_required";
  const isOffline = state === "offline";
  const isDisabled = state === "account_disabled";
  const isExpired = state === "expired";

  const handleCredentialsSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedUser = username.trim();
    const rawPass = password;
    setPassword("");
    onLogin(trimmedUser, rawPass);
  };

  const handleVerifySubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedCode = code.trim();
    setCode("");
    onVerify(trimmedCode);
  };

  const headerChip = isVerify
    ? { key: "step2", label: "第 2 / 2 步", tone: "direct" as const }
    : isExpired
      ? { key: "expired", label: "登录已过期", tone: "warning" as const }
      : isOffline
        ? { key: "offline", label: "网络离线", tone: "warning" as const }
        : isDisabled
          ? { key: "disabled", label: "账号已停用", tone: "danger" as const }
          : null;

  const title = initialLoading
    ? "正在读取米团账号"
    : isVerify
      ? "两步验证"
      : isOffline
        ? "暂时无法连接米团"
        : isDisabled
          ? "当前账号已停用"
          : isExpired
            ? "重新登录米团账号"
            : "登录米团账号";

  const subtitle = initialLoading
    ? "正在检查本机已保存的登录状态与网络连接，请稍候。"
    : isVerify
      ? "请输入验证器应用显示的 6 位动态验证码，完成身份核验。"
      : isOffline
        ? "无法连接米团服务刷新账号状态；这台电脑上已配置好的工具仍可照常使用。"
        : isDisabled
          ? "该米团账号已被管理员停用，无法继续同步额度或签发设备令牌。"
          : "使用米团成员账号登录，一键为本机 AI 编程工具接入共享号池。";

  return (
    <div className="flex min-h-full flex-col px-6 py-8">
      <section
        aria-label={title}
        className="m-auto w-full max-w-[400px] rounded-panel border border-border bg-surface p-6 shadow-v7-sm"
      >
        <div className="flex items-start gap-3.5">
          <img
            src={mituanLogo}
            alt=""
            draggable={false}
            className="h-10 w-10 shrink-0 rounded-panel border border-border bg-subtle p-1"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="m-0 text-title text-fg-1">{title}</h2>
              {headerChip && <CardChipBadge chip={headerChip} />}
            </div>
            <p className="mt-1 text-caption text-fg-2">{subtitle}</p>
          </div>
        </div>

        <div className="mt-5 space-y-4">
          {notice && (
            <NoticeSlot>
              <Notice tone="neutral" title={notice} />
            </NoticeSlot>
          )}

          {error && (
            <div role="alert">
              <Notice tone="danger" title={error.title}>
                {error.detail}
              </Notice>
            </div>
          )}

          {initialLoading ? (
            <div
              role="status"
              className="flex items-center justify-center gap-2.5 rounded-panel bg-subtle px-4 py-6 text-body text-fg-2"
            >
              <Loader2
                aria-hidden="true"
                className="h-4 w-4 animate-spin text-fg-2"
              />
              <span>正在连接米团服务…</span>
            </div>
          ) : isOffline ? (
            <div className="space-y-3">
              <Notice tone="warning" title="网络连接未就绪">
                请检查网络连接或系统代理设置后重试。如需清理这台电脑上的米团卡片，也可直接退出本机账号。
              </Notice>
              <div className="flex flex-col gap-2 pt-1">
                <Button
                  type="button"
                  variant="solid"
                  size="regular"
                  className="w-full"
                  disabled={busy}
                  onClick={onReload}
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      正在重连…
                    </>
                  ) : (
                    <>
                      <RefreshCw className="h-4 w-4" />
                      重新连接
                    </>
                  )}
                </Button>
                <Button
                  type="button"
                  variant="neutral"
                  size="regular"
                  className="w-full"
                  disabled={busy}
                  onClick={onOpenLogout}
                >
                  退出米团账号
                </Button>
              </div>
            </div>
          ) : isDisabled ? (
            <div className="space-y-3">
              <Notice tone="danger" title="账号无法继续使用">
                请联系管理员核实账号状态；你也可以先退出当前账号，自动恢复本机原有的工具配置。
              </Notice>
              <div className="flex flex-col gap-2 pt-1">
                <Button
                  type="button"
                  variant="solid"
                  size="regular"
                  className="w-full"
                  disabled={busy}
                  onClick={onOpenLogout}
                >
                  退出米团账号
                </Button>
                <Button
                  type="button"
                  variant="neutral"
                  size="regular"
                  className="w-full"
                  disabled={busy}
                  onClick={onReload}
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      检查中…
                    </>
                  ) : (
                    "重新检查状态"
                  )}
                </Button>
              </div>
            </div>
          ) : isVerify ? (
            <form className="space-y-4" onSubmit={handleVerifySubmit}>
              {username.trim() && (
                <div className="flex items-center justify-between rounded-control bg-subtle px-3 py-2 text-caption text-fg-2">
                  <span>正在验证账号</span>
                  <span className="font-medium text-fg-1">
                    {username.trim()}
                  </span>
                </div>
              )}
              <div className="space-y-1.5">
                <Label
                  htmlFor="mituan-2fa-code"
                  className="block text-caption font-medium text-fg-1"
                >
                  两步验证码
                </Label>
                <Input
                  id="mituan-2fa-code"
                  name="code"
                  type="text"
                  inputMode="numeric"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="两步验证码"
                  autoComplete="one-time-code"
                  required
                  disabled={busy}
                  autoFocus
                  className="font-mono tracking-widest"
                />
              </div>
              <div className="flex flex-col gap-2 pt-1">
                <Button
                  type="submit"
                  variant="solid"
                  size="regular"
                  className="w-full"
                  disabled={busy}
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      正在验证…
                    </>
                  ) : (
                    "验证"
                  )}
                </Button>
                <Button
                  type="button"
                  variant="neutral"
                  size="regular"
                  className="w-full"
                  disabled={busy}
                  onClick={() => {
                    setCode("");
                    onCancelVerify();
                  }}
                >
                  返回上一步
                </Button>
              </div>
            </form>
          ) : (
            <form className="space-y-4" onSubmit={handleCredentialsSubmit}>
              {isExpired && (
                <Notice tone="warning" title="登录会话已过期">
                  请使用原账号重新登录以刷新额度；如需切换其他米团账号，请先退出当前账号。
                </Notice>
              )}
              <div className="space-y-1.5">
                <Label
                  htmlFor="mituan-login-username"
                  className="block text-caption font-medium text-fg-1"
                >
                  账号
                </Label>
                <Input
                  id="mituan-login-username"
                  name="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="用户名或邮箱"
                  autoComplete="username"
                  required
                  disabled={busy}
                />
              </div>
              <div className="space-y-1.5">
                <Label
                  htmlFor="mituan-login-password"
                  className="block text-caption font-medium text-fg-1"
                >
                  密码
                </Label>
                <Input
                  id="mituan-login-password"
                  name="password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="密码"
                  autoComplete="current-password"
                  required
                  disabled={busy}
                />
              </div>
              <div className="flex flex-col gap-2 pt-1">
                <Button
                  type="submit"
                  variant="solid"
                  size="regular"
                  className="w-full"
                  disabled={busy}
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      正在登录…
                    </>
                  ) : (
                    "登录米团"
                  )}
                </Button>
                {isExpired && (
                  <Button
                    type="button"
                    variant="neutral"
                    size="regular"
                    className="w-full"
                    disabled={busy}
                    onClick={onOpenLogout}
                  >
                    退出米团账号
                  </Button>
                )}
              </div>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
