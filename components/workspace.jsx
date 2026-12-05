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
export function NavItem({ href, name, icon: Icon, current = false }) {
  return (
    <Link
      href={href}
      className={"workspace-tab" + (current ? " is-current" : "")}
      aria-current={current ? "page" : undefined}
    >
      <Icon aria-hidden size={19} />
      <span>{name}</span>
    </Link>
  );
}
export default function Workspace({ children }) {
  const pathname = usePathname(),
    router = useRouter();
  useEffect(() => {
    const redirects = new Set(["scan", "collection", "pokedex", "binder", "connect", "measure"]);
    function legacy() {
      const part = location.hash.slice(1);
      if (location.pathname === "/" && redirects.has(part)) router.replace("/" + part);
    }
    legacy();
    window.addEventListener("hashchange", legacy);
    return () => window.removeEventListener("hashchange", legacy);
  }, [router]);
  const menu = pages.map(([href, name, icon]) => (
    <NavItem
      key={href}
      {...{ href, name, icon }}
      current={pathname === href || (href === "/scan" && pathname === "/")}
    />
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
          <nav className="desktop-nav menu" aria-label="Разделы">
            {menu}
          </nav>
          <div className="rail-tools">
            <NavItem
              href="/connect"
              name="Подключение"
              icon={Smartphone}
              current={pathname === "/connect"}
            />
            <NavItem
              href="/design"
              name="Дизайн-система"
              icon={Palette}
              current={pathname === "/design"}
            />
          </div>
          <Link className="button phone-link" href="/connect" aria-label="Подключить телефон">
            <Smartphone aria-hidden size={17} />
            <span className="phone-full">Подключить телефон</span>
            <span className="phone-short">Телефон</span>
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
          <Palette aria-hidden size={15} /> Дизайн-система
        </Link>
      </footer>
    </>
  );
}
