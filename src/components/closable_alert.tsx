import { Alert, Checkbox, FormControlLabel, Stack } from "@mui/material";
import { ReactNode, useEffect, useState } from "react";

import { currentAccountSession } from "../lib/account_transition";
import { getConfig, saveConfig } from "../lib/config";
import { appMessage } from "../lib/message";

export interface ClosableAlertProps {
  configKey: string;
  alertType: "success" | "info" | "warning" | "error";
  message: ReactNode;
  description?: ReactNode;
}

export default function ClosableAlert(props: ClosableAlertProps) {
  const [show, setShow] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    void getConfig().then((config) => {
      if (active) setShow(config.show_alert_map[props.configKey] !== false);
    }).catch(() => { if (active) setShow(false); });
    return () => { active = false; };
  }, [props.configKey]);

  const notShowAgain = async () => {
    const session = currentAccountSession();
    try {
      const config = await getConfig(true);
      config.show_alert_map[props.configKey] = false;
      await saveConfig(config);
      setShow(false);
    } catch {
      if (session !== null && session === currentAccountSession()) appMessage().error("提示偏好未能保存，请重试。");
    }
  };

  if (!show) {
    return null;
  }

  return (
    <Alert
      severity={props.alertType}
      sx={{ borderRadius: "20px" }}
      onClose={() => setShow(false)}
    >
      <Stack spacing={1.5}>
        <div>{props.message}</div>
        {props.description ? <div>{props.description}</div> : null}
        <FormControlLabel
          control={<Checkbox size="small" onChange={notShowAgain} />}
          label="不再显示"
        />
      </Stack>
    </Alert>
  );
}
