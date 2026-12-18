import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import type { FriendlyError } from "./errors";

interface LogoutDialogProps {
  open: boolean;
  disableTokens: boolean;
  busy: boolean;
  error: FriendlyError | null;
  onDisableTokensChange: (checked: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export function LogoutDialog({
  open,
  disableTokens,
  busy,
  error,
  onDisableTokensChange,
  onConfirm,
  onCancel,
}: LogoutDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) {
          onCancel();
        }
      }}
    >
      <DialogContent className="max-w-md" zIndex="alert">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle
              aria-hidden="true"
              className="h-5 w-5 shrink-0 text-warning-text"
              strokeWidth={1.75}
            />
            <span>退出米团账号</span>
          </DialogTitle>
          <DialogDescription className="pt-1 text-body text-fg-2">
            请先关闭正在写入配置的 AI
            工具。确认退出后，本机将自动切回原有配置，并移除当前账号生成的米团卡片。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 px-6 py-2">
          {error && (
            <div role="alert">
              <Notice tone="danger" title={error.title}>
                {error.detail}
              </Notice>
            </div>
          )}

          <div className="rounded-panel border border-border bg-subtle px-3.5 py-3">
            <div className="flex items-start gap-2.5">
              <Checkbox
                id="mituan-logout-retire-tokens"
                checked={disableTokens}
                disabled={busy}
                aria-describedby="mituan-logout-retire-hint"
                onCheckedChange={(checked) =>
                  onDisableTokensChange(checked === true)
                }
                className="mt-0.5 shrink-0"
              />
              <div className="min-w-0 flex-1 space-y-1">
                <Label
                  htmlFor="mituan-logout-retire-tokens"
                  className="block cursor-pointer select-none text-body font-medium text-fg-1"
                >
                  同时停用本机绑定的设备令牌
                </Label>
                <p
                  id="mituan-logout-retire-hint"
                  className="m-0 text-caption text-fg-2"
                >
                  备份和导出文件可能留有明文密钥。
                  {disableTokens
                    ? "停用后旧密钥将立即失效，下次添加卡片时会自动申请新令牌。"
                    : "取消停用会让历史备份中的旧密钥继续可用，请妥善保管旧备份。"}
                </p>
              </div>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="neutral"
            size="compact"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="compact"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                正在退出…
              </>
            ) : (
              "确认退出"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
