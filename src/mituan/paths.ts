import { shortenHomePath } from "@/components/sessions/utils";
import { useCcSwitchSkillsDir } from "@/hooks/useSkills";
import { DATA_DIR_NAME } from "./policy";

// Uninstall backups are siblings of the app's skills directory, even in unified storage mode.
export function useMituanBackupDir() {
  const { data } = useCcSwitchSkillsDir();
  return data
    ? shortenHomePath(data.replace(/([\\/])skills[\\/]?$/, "$1skill-backups"))
    : `~/${DATA_DIR_NAME}/skill-backups`;
}
