import { TYPE_PROVIDER } from "./provider.type";
import {
  OcrCaptureMode,
  ScreenshotConfig,
  ScreenshotMode,
} from "./settings";

export interface ModelListState {
  status: "idle" | "loading" | "ok" | "unsupported" | "error";
  models: string[];
  error?: string;
}

export interface UseSettingsReturn {
  screenshotConfiguration: ScreenshotConfig;
  setScreenshotConfiguration: React.Dispatch<
    React.SetStateAction<ScreenshotConfig>
  >;
  handleScreenshotModeChange: (value: ScreenshotMode) => void;
  handleScreenshotPromptChange: (value: string) => void;
  handleScreenshotEnabledChange: (enabled: boolean) => void;
  handleOcrCaptureModeChange: (value: OcrCaptureMode) => void;
  handleOcrModeChange: (value: ScreenshotMode) => void;
  handleOcrPromptChange: (value: string) => void;
  allAiProviders: TYPE_PROVIDER[];
  allSttProviders: TYPE_PROVIDER[];
  selectedAIProvider: { provider: string; variables: Record<string, string> };
  selectedSttProvider: {
    provider: string;
    variables: Record<string, string>;
  };
  onSetSelectedAIProvider: (provider: {
    provider: string;
    variables: Record<string, string>;
  }) => void;
  onSetSelectedSttProvider: (provider: {
    provider: string;
    variables: Record<string, string>;
  }) => void;
  handleDeleteAllChatsConfirm: () => void;
  showDeleteConfirmDialog: boolean;
  setShowDeleteConfirmDialog: React.Dispatch<React.SetStateAction<boolean>>;
  variables: { key: string; value: string }[];
  sttVariables: { key: string; value: string }[];
  modelList: ModelListState;
  refreshModels: () => void;
}
