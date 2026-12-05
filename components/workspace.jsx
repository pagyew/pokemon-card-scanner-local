"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { ScanLine, Layers, BookOpen, BookOpenText, Smartphone, Palette } from "lucide-react";
const pages = [
  ["/scan", "Сканер", ScanLine],
  ["/collection", "Коллекция", Layers],
  ["/pokedex", "Покедекс", BookOpenText],
  ["/binder", "Альбомы", BookOpen],
];
export default function Workspace({ children }) {
  const pathname = usePathname(),
    router = useRouter();
  useEffect(() => {
    const redirects = new Set(["scan", "collection", "pokedex", "binder", "connect", "measure"]);
    function legacy() {
      const part = location.hash.slice(1);
      if (redirects.has(part)) router.replace("/" + part);
    }
    legacy();
    window.addEventListener("hashchange", legacy);
    return () => window.removeEventListener("hashchange", legacy);
  }, [router]);
  const menu = pages.map(([href, name, Icon]) => (
    <Link
      className={
        "workspace-tab" +
        (pathname === href || (pathname === "/" && href === "/scan") ? " is-current" : "")
      }
      key={href}
      href={href}
      aria-current={
        pathname === href || (pathname === "/" && href === "/scan") ? "page" : undefined
      }
    >
      <Icon aria-hidden size={18} />
      <span>{name}</span>
    </Link>
  ));
  return (
    <>
      <a href="#main" className="skip-link">
        К содержимому
      </a>
      <header className="site-header navbar" aria-label="Картотека">
        <div className="header-inner">
          <Link href="/scan" className="wordmark">
            <img src="/brand/mark.svg" alt="" width="34" height="34" />
            Картотека
          </Link>
          <nav className="desktop-nav" aria-label="Разделы">
            {menu}
          </nav>
          <Link className="button phone-link" href="/connect">
            <Smartphone size={16} /> <span>Подключить телефон</span>
          </Link>
        </div>
      </header>
      <main id="main" className="workspace-main">
        {children}
      </main>
      <nav className="mobile-nav" aria-label="Разделы на телефоне">
        {menu}
      </nav>
      <footer className="site-footer">
        <span>Картотека</span>
        <Link href="/design">
          <Palette size={14} /> Дизайн-система
        </Link>
      </footer>
    </>
  );
}
