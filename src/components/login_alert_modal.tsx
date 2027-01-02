import { Dialog, DialogContent, DialogTitle } from "@mui/material";
import { LoginAlert } from "./login_alert";

export function LoginAlertModal({
  open,
  onCancelLogin,
  onLogin,
}: {
  open: boolean;
  onCancelLogin?: () => void;
  onLogin?: () => void;
}) {
  return (
    <Dialog open={open} onClose={onCancelLogin} fullWidth maxWidth="xs">
      <DialogTitle>登录验证</DialogTitle>
      <DialogContent>
        {open && <LoginAlert onScanSuccess={() => onLogin?.()} />}
      </DialogContent>
    </Dialog>
  );
}
