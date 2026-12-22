import { Header } from "@/components";
import { UseSettingsReturn, TYPE_PROVIDER } from "@/types";
import { useState } from "react";
import { Providers } from "./Providers";
import { ByokProviderCard } from "../byok/ByokProviderCard";
import { CustomProviderList } from "../byok/CustomProviderList";

export const STTProviders = (settings: UseSettingsReturn) => {
  const [editing, setEditing] = useState<TYPE_PROVIDER | null>(null);
  return (
    <div id="stt-providers" className="space-y-3">
      <Header
        title="Choose your STT provider"
        description="Pick a built-in provider, or add your own below — base URL, key, model."
        isMainTitle
      />

      {/* Providers Selection (built-ins + saved custom providers, by name) */}
      <Providers {...settings} />
      {/* Streaming availability for the selected provider */}
      {/* Edit / delete icons for saved custom providers */}
      <CustomProviderList
        kind="stt"
        onEdit={(provider) => setEditing(provider)}
      />
      {/* Simple BYOK form with streaming detection, collapsed by default */}
      <ByokProviderCard
        kind="stt"
        editing={editing}
        onFinishEdit={() => setEditing(null)}
      />
    </div>
  );
};
