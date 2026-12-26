import { Card, Header } from "@/components";
import { UseSettingsReturn, TYPE_PROVIDER } from "@/types";
import { useState } from "react";
import { Providers } from "./Providers";
import { ByokProviderCard } from "../byok/ByokProviderCard";
import { CustomProviderList } from "../byok/CustomProviderList";

export const STTProviders = (settings: UseSettingsReturn) => {
  const [editing, setEditing] = useState<TYPE_PROVIDER | null>(null);
  return (
    <div id="stt-providers" className="space-y-3">
      <Card className="p-4 space-y-4 border-input/50 !bg-transparent">
        <Header
          title="Choose your STT Provider"
          description="Pick a provider, add its key, model and language."
          isMainTitle
        />
        <Providers {...settings} />
      </Card>
      <CustomProviderList
        kind="stt"
        onEdit={(provider) => setEditing(provider)}
      />
      <ByokProviderCard
        kind="stt"
        editing={editing}
        onFinishEdit={() => setEditing(null)}
      />
    </div>
  );
};
