import { useEffect, useState } from "react";
import { Button } from "@/components";
import {
  CheckCircle2Icon,
  LoaderIcon,
  ShieldAlertIcon,
  ChevronDownIcon,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { cn } from "@/lib/utils";

interface PermissionFlowProps {
  onPermissionGranted: () => void;
  onPermissionDenied: () => void;
}

type PermissionState = "checking" | "granted" | "denied" | "requesting";

export const PermissionFlow = ({
  onPermissionGranted,
  onPermissionDenied,
}: PermissionFlowProps) => {
  const [permissionState, setPermissionState] =
    useState<PermissionState>("checking");
  const [checkAttempts, setCheckAttempts] = useState(0);
  const [showManual, setShowManual] = useState(false);

  useEffect(() => {
    checkPermission();
  }, []);

  const checkPermission = async () => {
    try {
      setPermissionState("checking");
      const hasAccess = await invoke<boolean>("check_system_audio_access");

      if (hasAccess) {
        setPermissionState("granted");
        setTimeout(() => onPermissionGranted(), 500);
      } else {
        setPermissionState("denied");
        onPermissionDenied();
      }
    } catch (error) {
      console.error("Permission check failed:", error);
      setPermissionState("denied");
      onPermissionDenied();
    }
  };

  const requestPermission = async () => {
    try {
      setPermissionState("requesting");
      await invoke("request_system_audio_access");

      let attempts = 0;
      const maxAttempts = 20;

      const pollInterval = setInterval(async () => {
        attempts++;
        setCheckAttempts(attempts);

        try {
          const hasAccess = await invoke<boolean>("check_system_audio_access");

          if (hasAccess) {
            clearInterval(pollInterval);
            setPermissionState("granted");
            setTimeout(() => onPermissionGranted(), 500);
          } else if (attempts >= maxAttempts) {
            clearInterval(pollInterval);
            setPermissionState("denied");
            onPermissionDenied();
          }
        } catch (error) {
          console.error("Permission poll failed:", error);
        }
      }, 1000);
    } catch (error) {
      console.error("Permission request failed:", error);
      setPermissionState("denied");
      onPermissionDenied();
    }
  };

  const stateConfig = {
    checking: {
      icon: <LoaderIcon className="w-5 h-5 animate-spin" />,
      title: "Checking Permissions",
      description: "Verifying system audio access...",
      tone: "info",
    },
    granted: {
      icon: <CheckCircle2Icon className="w-5 h-5" />,
      title: "Permission Granted",
      description: "Starting capture...",
      tone: "ok",
    },
    requesting: {
      icon: <LoaderIcon className="w-5 h-5 animate-spin" />,
      title: "Waiting for Permission",
      description: `Enable Hyperly in System Settings (${checkAttempts}/20)`,
      tone: "warn",
    },
    denied: {
      icon: <ShieldAlertIcon className="w-5 h-5" />,
      title: "Permission Required",
      description: "Grant access to capture system audio",
      tone: "muted",
    },
  };

  const config = stateConfig[permissionState];

  return (
    <div
      className={cn(
        "hyperly-permission-card lg-surface lg-surface--notice",
        `hyperly-permission-card--${config.tone}`
      )}
    >
      <div className="flex items-start gap-3">
        <div className="hyperly-permission-icon flex-shrink-0">{config.icon}</div>
        <div className="flex-1 min-w-0">
          <h3 className="hyperly-permission-title font-semibold text-sm mb-0.5">
            {config.title}
          </h3>
          <p className="hyperly-permission-description text-xs">
            {config.description}
          </p>

          {permissionState === "denied" && (
            <div className="mt-3 space-y-2">
              <Button onClick={requestPermission} size="sm" className="w-full">
                Grant Permission
              </Button>
              <button
                type="button"
                onClick={() => setShowManual(!showManual)}
                className="hyperly-permission-link w-full flex items-center justify-center gap-1 text-xs"
              >
                Manual setup
                <ChevronDownIcon
                  className={cn(
                    "w-3 h-3 transition-transform",
                    showManual && "rotate-180"
                  )}
                />
              </button>
              {showManual && (
                <ol className="hyperly-permission-steps text-xs space-y-1 list-decimal list-inside pt-2 border-t border-border/50">
                  <li>Open System Settings</li>
                  <li>Go to Privacy & Security</li>
                  <li>Select Screen & System Audio Recording</li>
                  <li>Enable Hyperly</li>
                </ol>
              )}
            </div>
          )}

          {permissionState === "requesting" && (
            <div className="mt-3 flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={checkPermission}
                className="text-xs"
              >
                Check Now
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
