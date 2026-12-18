import { useState, type FormEvent } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import mituanLogo from "@/assets/icons/logo.svg";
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
  onLocalRestoreLogout: () => void;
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
  onLocalRestoreLogout,
}: LoginCardProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");

  const state = session?.state;
  const initialLoading = !session && busy;
  const isVerify = state === "verification_required";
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

  const title = initialLoading
    ? "正在恢复米团会话"
    : isVerify
      ? "两步验证"
      : isDisabled
        ? "当前账号已停用"
        : isExpired
          ? "登录会话已过期"
          : "登录米团账号";

  const subtitle = initialLoading
    ? "正在检查本机保存的登录状态，请稍候。"
    : isVerify
      ? "请输入验证器应用显示的 6 位动态验证码。"
      : isDisabled
        ? "该米团账号当前已被管理员停用，无法继续使用本软件。"
        : isExpired
          ? "本机保存的登录状态已失效，请重新登录以继续使用。"
          : "使用米团成员账号登录，一键为本机 AI 工具接入共享号池。";

  return (
    <div className="flex flex-1 flex-col px-6 pb-14 pt-4">
      <section aria-label={title} className="m-auto w-full max-w-[360px]">
        <div className="flex flex-col items-center text-center">
          <img
            src={mituanLogo}
            alt=""
            draggable={false}
            className="mb-4 h-14 w-14 shrink-0 select-none"
          />
          <h1 className="m-0 text-page font-semibold text-fg-1">{title}</h1>
          <p className="mt-1.5 text-body text-fg-2">{subtitle}</p>
        </div>

        <div className="mt-6 space-y-4">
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
              className="flex items-center justify-center gap-2 py-4 text-body text-fg-2"
            >
              <Loader2
                aria-hidden="true"
                className="h-4 w-4 animate-spin text-fg-2"
              />
              <span>正在读取登录状态…</span>
            </div>
          ) : isDisabled ? (
            <div className="space-y-4">
              <Notice tone="danger" title="账号无法继续使用">
                请联系管理员核实账号状态；你可先在本地退出并切回原有工具配置，无需等待面板在线。
              </Notice>
              <div className="flex flex-col gap-2 pt-1">
                <Button
                  type="button"
                  variant="solid"
                  size="regular"
                  className="w-full"
                  disabled={busy}
                  onClick={onLocalRestoreLogout}
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      正在恢复原配置…
                    </>
                  ) : (
                    "退出并恢复原配置"
                  )}
                </Button>
                <Button
                  type="button"
                  variant="neutral"
                  size="regular"
                  className="w-full"
                  disabled={busy}
                  onClick={onReload}
                >
                  <RefreshCw className="h-4 w-4" />
                  重新检查状态
                </Button>
              </div>
            </div>
          ) : isVerify ? (
            <form className="space-y-4" onSubmit={handleVerifySubmit}>
              {username.trim() && (
                <p className="m-0 text-center text-body text-fg-2">
                  正在验证账号{" "}
                  <span className="font-medium text-fg-1">
                    {username.trim()}
                  </span>
                </p>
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
                  placeholder="6 位动态验证码"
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
                <Notice tone="warning" title="请重新验证登录身份">
                  使用原米团账号登录后即可继续使用；也可点击下方「退出并恢复原配置」。本机退出后设备令牌仍然有效，需要停用请重新登录后再退出，或到网页端撤销。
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
                    onClick={onLocalRestoreLogout}
                  >
                    退出并恢复原配置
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
