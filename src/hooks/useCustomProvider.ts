import { useState } from "react";
import { TYPE_PROVIDER } from "@/types";
import { AI_PROVIDERS } from "@/config";
import { useApp } from "@/contexts";
import { validateCurl } from "@/lib";
import { providerDelete, providerSave } from "@/lib/rust/providers";
import { templateFromCurl } from "@/lib/rust/provider-template";

export function useCustomAiProviders() {
  const { loadData, allAiProviders } = useApp();
  const [showForm, setShowForm] = useState(false);
  const [editingProvider, setEditingProvider] = useState<string | null>(null);
  const [formData, setFormData] = useState<TYPE_PROVIDER>({
    id: "",
    streaming: false,
    responseContentPath: "",
    isCustom: true,
    curl: "",
  });

  const [errors, setErrors] = useState<{ [key: string]: string }>({});
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  const handleEdit = (providerId: string) => {
    const provider = allAiProviders.find((p) => p.id === providerId);
    if (!provider) return;

    setFormData({ ...provider });
    setEditingProvider(providerId);
    setShowForm(!showForm);
    setErrors({});
  };

  const handleAutoFill = (providerId: string) => {
    const provider = AI_PROVIDERS.find((p) => p.id === providerId);
    if (!provider) return;

    setFormData({
      ...provider,
      curl: provider.curl,
    });

    setErrors({});
  };

  const handleDelete = (providerId: string) => {
    setDeleteConfirm(providerId);
  };

  const confirmDelete = async () => {
    if (!deleteConfirm) return;
    try {
      await providerDelete(deleteConfirm);
      setDeleteConfirm(null);
      loadData();
    } catch (error) {
      console.error("Error deleting custom provider:", error);
    }
  };

  const cancelDelete = () => {
    setDeleteConfirm(null);
  };

  const handleSave = async () => {
    const newErrors: { [key: string]: string } = {};

    if (!formData.curl.trim()) {
      newErrors.curl = "Curl command is required";
    } else {
      const validation = validateCurl(formData.curl, ["TEXT"]);
      if (!validation.isValid) {
        newErrors.curl = validation.message || "";
      }
    }

    if (!formData.responseContentPath?.trim()) {
      newErrors.responseContentPath = "Response content path is required";
    }

    setErrors(newErrors);
    if (Object.keys(newErrors).length > 0) return;

    try {
      const extracted = templateFromCurl(formData.curl, {
        responseContentPath: formData.responseContentPath ?? null,
        streaming: formData.streaming === true,
        scrubSecrets: true,
      });
      const id =
        editingProvider ||
        `custom-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
      await providerSave({
        id,
        kind: "ai",
        name: formData.name || id,
        template: extracted.template,
        variables: {},
        supportsImages:
          formData.supportsImages ?? formData.curl.includes("{{IMAGE}}"),
        streaming: formData.streaming === true,
        ...(extracted.apiKey ? { apiKey: extracted.apiKey } : {}),
      });

      setEditingProvider(null);
      setShowForm(false);
      setFormData({
        id: "",
        streaming: false,
        responseContentPath: "",
        isCustom: true,
        curl: "",
      });
      loadData();
    } catch (error) {
      console.error("Error saving custom provider:", error);
      setErrors({ curl: "Could not save the provider — try again." });
    }
  };

  return {
    errors,
    setErrors,
    showForm,
    setShowForm,
    editingProvider,
    setEditingProvider,
    deleteConfirm,
    formData,
    setFormData,
    handleSave,
    handleAutoFill,
    handleEdit,
    handleDelete,
    confirmDelete,
    cancelDelete,
  };
}
