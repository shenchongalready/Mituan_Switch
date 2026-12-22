import { shortenHomePath } from "@/components/sessions/utils";
import { useEffect, useState } from "react";
import { skillsApi } from "@/lib/api/skills";
import { DATA_DIR_NAME } from "./policy";

// Uninstall backups are siblings of the app's skills directory, even in unified storage mode.
export function useMituanBackupDir() {
  const [data, setDir] = useState<string>();
  useEffect(() => {
    let mounted = true;
    void skillsApi
      .getCcSwitchSkillsDir()
      .then((dir) => {
        if (mounted) setDir(dir);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);
  return data
    ? shortenHomePath(data.replace(/([\\/])skills[\\/]?$/, "$1skill-backups"))
    : `~/${DATA_DIR_NAME}/skill-backups`;
}
