import { Header } from "@/components";
import { UseSettingsReturn, TYPE_PROVIDER } from "@/types";
import { useState } from "react";
import { Providers } from "./Providers";
import { ByokProviderCard } from "../byok/ByokProviderCard";
import { CustomProviderList } from "../byok/CustomProviderList";

export const AIProviders = (settings: UseSettingsReturn) => {
  const [editing, setEditing] = useState<TYPE_PROVIDER | null>(null);
  return (
    <div id="ai-providers" className="space-y-3">
      <Header
        title="Choose your AI provider"
        description="Pick a built-in provider, or add your own below — base URL, key, model."
        isMainTitle
      />

      {/* Providers Selection (built-ins + saved custom providers, by name) */}
      <Providers {...settings} />
      {/* Edit / delete icons for saved custom providers */}
      <CustomProviderList
        kind="ai"
        onEdit={(provider) => setEditing(provider)}
      />
      {/* Simple BYOK form, collapsed until the user asks for it or edits one */}
      <ByokProviderCard
        kind="ai"
        editing={editing}
        onFinishEdit={() => setEditing(null)}
      />
    </div>
  );
};
