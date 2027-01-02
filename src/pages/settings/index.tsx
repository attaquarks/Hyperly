import {
  Theme,
  AlwaysOnTopToggle,
  AppIconToggle,
  LiquidGlassSettings,
  PersonalContext,
} from "./components";
import { PageLayout } from "@/layouts";

const Settings = () => {
  return (
    <PageLayout
      title="Settings"
      description="Manage your settings and personal interview context"
    >
      {/* Personal Context (interview / meeting context) */}
      <PersonalContext />

      {/* Theme */}
      <Theme />

      {/* Overlay glass tint and native blur */}
      <LiquidGlassSettings />

      {/* App Icon Toggle */}
      <AppIconToggle />

      {/* Always On Top Toggle */}
      <AlwaysOnTopToggle />
    </PageLayout>
  );
};

export default Settings;
