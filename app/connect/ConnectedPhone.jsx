import { ArrowRight, Smartphone } from "lucide-react";

export function ConnectedPhone({ heading: Heading = "h2", scannerHref = "/scan" }) {
  return (
    <div className="empty-state">
      <Smartphone aria-hidden />
      <Heading>Телефон подключён</Heading>
      <a href={scannerHref} className="button is-primary">
        Открыть сканер <ArrowRight size={17} aria-hidden />
      </a>
    </div>
  );
}
