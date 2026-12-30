import { invoke } from "@tauri-apps/api/core";

// Last row of Listen: the shape (Card / Pill) is chosen only from dashboard
// Settings now, so the overlay footer keeps just the hide shortcut. Hide goes
// through the same Rust path as Ctrl+\ so the visibility flag never desyncs.
export const ListenFooter = () => {
  const hide = () => {
    void invoke("toggle_main_window").catch((err) =>
      console.error("Failed to hide window:", err)
    );
  };

  return (
    <div className="hyperly-overlay-footer lg-surface lg-surface--footer">
      <span className="hyperly-footer-mark" aria-hidden="true">
        Hyperly
      </span>
      <button
        type="button"
        className="hyperly-icon-btn hyperly-hide-btn"
        onClick={hide}
        title="Hide window"
      >
        Hide · Ctrl+\
      </button>
    </div>
  );
};
