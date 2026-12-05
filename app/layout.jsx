import "bulma/css/bulma.min.css";
import "./tokens.css";
import "./globals.css";
import Workspace from "@/components/workspace";
export const metadata = {
  title: { default: "Картотека", template: "%s · Картотека" },
  description: "Локальный сканер Pokémon TCG, коллекция иллюстраций и физические альбомы.",
};
export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#ffffff",
};
export default function Layout({ children }) {
  return (
    <html lang="ru" data-theme="light">
      <body>
        <Workspace>{children}</Workspace>
      </body>
    </html>
  );
}
