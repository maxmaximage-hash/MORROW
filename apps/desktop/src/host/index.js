import { defineModule } from "../platform/modules";

export const morrowLocalHostModule = defineModule({
  id: "private-domain.local-host",
  name: "MORROW 本地宿主",
  scope: "application",
  appId: "planner",
  capabilities: {
    browserPreview: true,
    desktopWindow: true,
    localLibrary: true,
    nativeSystemAccess: true,
  },
});
