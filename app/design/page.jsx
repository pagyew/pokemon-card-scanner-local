import Link from "next/link";
import { ArrowDownToLine, ArrowRight, ScanLine, Layers, BookOpen } from "lucide-react";
import "./design.css";
export const metadata = { title: "Дизайн-система" };
const colors = [
  ["Бумага", "paper", "#FFFFFF"],
  ["Чернила", "ink", "#22221F"],
  ["Подпись", "muted", "#64645F"],
  ["Разделитель", "line", "#DEDED9"],
  ["Закладка", "gold", "#F2C94C"],
  ["Фокус", "focus", "#2169AB"],
];
export default function Design() {
  return (
    <article className="design-page">
      <header className="design-header">
        <div>
          <p className="edition">Руководство по стилю · 1.0</p>
          <h1 className="page-title">Дизайн-система</h1>
          <p>
            Картотека — личный справочник коллекционера. Главные изображения в нём — твои карты.
          </p>
        </div>
        <img src="/card-spot.webp" width="245" height="168" alt="" />
      </header>
      <section className="guide-section">
        <h2>Знак и название</h2>
        <div className="brand-specimen">
          <img src="/brand/wordmark.svg" width="305" height="76" alt="Картотека" />
        </div>
        <p>
          Переплёт и золотая метка обозначают место карты в альбоме. Компактный знак используется
          для иконки приложения.
        </p>
        <div className="button-row">
          <a href="/brand/mark.svg" className="button" download>
            <ArrowDownToLine size={16} />
            Знак SVG
          </a>
          <a href="/brand/wordmark.svg" className="button" download>
            Название со знаком
          </a>
        </div>
      </section>
      <section className="guide-section">
        <h2>Цвет</h2>
        <div className="swatches">
          {colors.map(([name, token, hex]) => (
            <div key={token}>
              <span style={{ background: "var(--k-" + token + ")" }} />
              <b>{name}</b>
              <code>{hex}</code>
            </div>
          ))}
        </div>
      </section>
      <section className="guide-section">
        <h2>Шрифт и номера</h2>
        <p>
          Локальный Inter для русского и латиницы, системные шрифты устройства для японского и
          китайского. Номера карт выровнены по разрядам.
        </p>
        <div className="type-sheet">
          <strong>Последняя карта</strong>
          <p>
            <span lang="ja">ピカチュウV-UNION</span> · <span lang="zh-Hans">皮卡丘V-UNION</span>
          </p>
          <code>№ 0025　111/S-P</code>
        </div>
      </section>
      <section className="guide-section">
        <h2>Действия и состояния</h2>
        <p>Основное действие одно. Название и иконка вместе объясняют, что произойдёт.</p>
        <div className="button-row">
          <Link className="button is-primary" href="/scan">
            <ScanLine size={17} />
            Открыть сканер
          </Link>
          <Link className="button" href="/collection">
            <Layers size={17} />
            Коллекция
          </Link>
          <Link className="button is-light" href="/binder">
            <BookOpen size={17} />
            Альбомы
          </Link>
        </div>
        <div className="status-examples">
          <span>✓ Добавлено</span>
          <span>Выпуск уточняется</span>
          <span>Камера недоступна</span>
        </div>
      </section>
      <footer className="guide-foot">
        <a href="https://github.com/pagyew/pokemon-card-scanner-local/blob/main/docs/design-system.md">
          Токены и правила компонентов <ArrowRight size={15} />
        </a>
      </footer>
    </article>
  );
}
