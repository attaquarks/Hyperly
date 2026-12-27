import { Card, Header } from "@/components";
import { UseSettingsReturn, TYPE_PROVIDER } from "@/types";
import { useState } from "react";
import { Providers } from "./Providers";
import { ByokProviderCard } from "../byok/ByokProviderCard";
import { CustomProviderList } from "../byok/CustomProviderList";

export const AIProviders = (settings: UseSettingsReturn) => {
  const [editing, setEditing] = useState<TYPE_PROVIDER | null>(null);
  return (
    <div id="ai-providers" className="space-y-3">
      <Card className="p-4 space-y-4 border-input/50 !bg-transparent">
        <Header
          title="Choose your AI provider"
          description="Pick a provider, add its key and model."
          isMainTitle
        />
        <Providers {...settings} />
        <CustomProviderList
          kind="ai"
          onEdit={(provider) => setEditing(provider)}
        />
      </Card>
      <ByokProviderCard
        kind="ai"
        editing={editing}
        onFinishEdit={() => setEditing(null)}
      />
    </div>
  );
};
