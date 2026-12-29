import { useState } from "react";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { Input } from "./input";

export const ApiKeyInput = ({
  value,
  onChange,
  placeholder = "**********",
  onCopy,
  hideReveal = false,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Copy through Rust/keychain without revealing the key in the DOM. */
  onCopy?: () => Promise<boolean | void> | boolean | void;
  /** Stored/keychain value: never offer a reveal toggle. */
  hideReveal?: boolean;
}) => {
  const [visible, setVisible] = useState(false);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      if (onCopy) {
        const ok = await onCopy();
        if (ok === false) return;
      } else {
        if (!value) return;
        await navigator.clipboard.writeText(value);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      // Clipboard may be unavailable in some webviews; nothing to copy then.
    }
  };

  return (
    <div className="relative">
      <Input
        type={visible ? "text" : "password"}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-11 pr-20 border-1 border-input/50 focus:border-primary/50 transition-colors"
      />
      <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
        {!hideReveal ? (
          <button
            type="button"
            onClick={() => setVisible((current) => !current)}
            aria-label={visible ? "Hide API key" : "Show API key"}
            title={visible ? "Hide API key" : "Show API key"}
            className="p-2 text-muted-foreground hover:text-foreground transition-colors"
          >
            {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => void copy()}
          aria-label="Copy API key"
          title="Copy API key"
          disabled={!value && !onCopy}
          className="p-2 text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
        >
          {copied ? <Check className="h-4 w-4 text-green-500" /> : <Copy className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
};
