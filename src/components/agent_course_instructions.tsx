import { useEffect, useState } from "react";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from "@mui/material";
import { courseInstructions } from "../lib/agent_course";

export default function CourseInstructions({ courseId, name, account }: { courseId: number; name: string; account: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    let current = true;
    setText(undefined);
    setError("");
    void courseInstructions.forAccount(account).get(String(courseId))
      .then(value => { if (current) setText(value ?? ""); })
      .catch(reason => { if (current) setError(String(reason)); });
    return () => { current = false; };
  }, [account, courseId, open]);
  const save = async () => {
    if (busy || text === undefined) return;
    setBusy(true);
    try {
      const store = courseInstructions.forAccount(account);
      if (text.trim()) await store.set(String(courseId), text.trim());
      else await store.remove(String(courseId));
      setOpen(false);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  return <>
    <Button onClick={() => setOpen(true)}>课程指令</Button>
    <Dialog open={open} onClose={() => { if (!busy) setOpen(false); }} maxWidth="sm" fullWidth>
      <DialogTitle>课程指令 · {name}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary">
          此工作区的会话发送普通消息时，会将这些偏好一并交给所选 Agent。留空可清除。请勿填写密钥。
        </Typography>
        <TextField multiline minRows={5} maxRows={12} fullWidth margin="normal" autoFocus disabled={busy || text === undefined}
          value={text ?? ""} onChange={e => setText(e.target.value)} placeholder="例如，优先参考本学期课件，术语保留中英文对照。"
          inputProps={{ maxLength: 2000, "aria-label": "课程指令" }} />
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={() => setOpen(false)}>取消</Button>
        <Button disabled={busy || text === undefined} onClick={() => void save()}>保存</Button>
      </DialogActions>
    </Dialog>
  </>;
}
