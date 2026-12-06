"use client";
import { useEffect, useId, useRef, useState } from "react";
import { X, Image as ImageIcon, CheckCircle2, Info, CircleAlert } from "lucide-react";

const styles = {
  primary: "is-primary",
  secondary: "",
  quiet: "is-ghost",
  soft: "is-light",
  danger: "is-danger is-light",
};
export function Button({
  variant = "secondary",
  compact = false,
  loading = false,
  disabled = false,
  type = "button",
  className = "",
  ...props
}) {
  return (
    <button
      type={type}
      className={[
        "button",
        styles[variant],
        compact && "is-small",
        loading && "is-loading",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    />
  );
}
export function IconButton({ label, children, ...props }) {
  return (
    <Button
      variant="quiet"
      {...props}
      className={["icon-button", props.className].filter(Boolean).join(" ")}
      aria-label={label}
      title={label}
    >
      {children}
    </Button>
  );
}
export function Notice({ tone = "info", children, announce = true }) {
  const Icon = tone === "error" ? CircleAlert : tone === "success" ? CheckCircle2 : Info;
  return (
    <div
      className={"notification k-notice notice-" + tone}
      role={announce ? (tone === "error" ? "alert" : "status") : undefined}
    >
      <Icon size={18} aria-hidden />
      <span>{children}</span>
    </div>
  );
}
export function Dialog({
  title,
  onClose,
  closeDisabled = false,
  children,
  footer,
  wide = false,
  initialFocus,
  focusScope = title,
  description,
}) {
  const ref = useRef(null),
    heading = useRef(null),
    opener = useRef(null),
    label = useId(),
    descriptionId = useId();
  useEffect(() => {
    const dialog = ref.current;
    opener.current = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener.current instanceof HTMLElement && opener.current.isConnected)
        opener.current.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const node = ref.current;
    // Opening the picker on a phone should reveal the cards before the software keyboard.
    const deferKeyboard =
      initialFocus === "input" && window.matchMedia("(pointer: coarse)").matches;
    const target = initialFocus && !deferKeyboard ? node.querySelector(initialFocus) : null;
    (target || heading.current)?.focus({ preventScroll: true });
    node.querySelector(".modal-card-body")?.scrollTo(0, 0);
  }, [focusScope, initialFocus]);
  return (
    <dialog
      ref={ref}
      className={"k-dialog" + (wide ? " dialog-wide" : "")}
      aria-labelledby={label}
      aria-describedby={description ? descriptionId : undefined}
      onKeyDownCapture={(e) => {
        if (
          e.key === "Escape" &&
          e.target.closest("dialog") === ref.current &&
          !e.nativeEvent.isComposing
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (!closeDisabled) onClose();
        }
      }}
      onCancel={(e) => {
        if (e.target !== ref.current) return;
        e.preventDefault();
        if (!closeDisabled) onClose();
      }}
      onClick={(e) => {
        if (closeDisabled || e.target !== ref.current) return;
        const bounds = ref.current.getBoundingClientRect();
        if (
          e.clientX < bounds.left ||
          e.clientX > bounds.right ||
          e.clientY < bounds.top ||
          e.clientY > bounds.bottom
        )
          onClose();
      }}
    >
      <div className="modal-card">
        <header className="modal-card-head">
          <div>
            <h2 className="modal-card-title" ref={heading} id={label} tabIndex={-1}>
              {title}
            </h2>
            {description && <p id={descriptionId}>{description}</p>}
          </div>
          <IconButton label="Закрыть" onClick={onClose} disabled={closeDisabled}>
            <X size={20} aria-hidden />
          </IconButton>
        </header>
        <div className="modal-card-body">{children}</div>
        {footer && <footer className="modal-card-foot">{footer}</footer>}
      </div>
    </dialog>
  );
}
export function ArtImage({ card, alt = "", className = "" }) {
  const url =
    typeof card?.image_url === "string" && card.image_url.startsWith("/api/catalog/image?")
      ? card.image_url
      : card?.printing_id
        ? "/api/catalog/image?printing_id=" + encodeURIComponent(card.printing_id)
        : null;
  const [failed, setFailed] = useState(null);
  if (!url || url === failed)
    return (
      <span
        className={"art-fallback " + className}
        role={alt ? "img" : undefined}
        aria-label={alt ? "Эталон недоступен · " + alt : undefined}
        aria-hidden={!alt || undefined}
      >
        <ImageIcon size={23} />
      </span>
    );
  return (
    <img
      className={className}
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(url)}
    />
  );
}
