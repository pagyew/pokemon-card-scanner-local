"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Download, Smartphone, Camera } from "lucide-react";
import { api } from "@/lib/client.mjs";
import "./connect.css";
export default function Connect() {
  const [connection, setConnection] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const status = await api("/api/status");
        const result = status.desktop ? await api("/api/connect") : { paired: true };
        if (mounted) setConnection(result);
      } catch (e) {
        if (mounted) setError(e.message);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);
  return (
    <article className="connect-page">
      <header className="page-heading">
        <h1 className="page-title">Подключить телефон</h1>
        <p>Телефон снимает карту. Домашний компьютер распознаёт её и хранит коллекцию.</p>
      </header>
      {error ? (
        <div className="empty-state">
          <Smartphone aria-hidden />
          <h2>Открой подключение на компьютере</h2>
          <p>{error}</p>
        </div>
      ) : !connection ? (
        <p role="status">Открываем подключение…</p>
      ) : connection.paired ? (
        <div className="empty-state">
          <Smartphone aria-hidden />
          <h2>Телефон подключён</h2>
          <Link href="/scan" className="button is-primary">
            Открыть сканер <ArrowRight size={17} />
          </Link>
        </div>
      ) : (
        <div className="connect-grid">
          <div className="qr-panel">
            <img
              src={connection.qr}
              alt="QR-код для подключения к этой Картотеке"
              width="216"
              height="216"
            />
            <p>Наведи камеру телефона</p>
          </div>
          <div>
            <ol className="pair-steps">
              <li>
                <strong>Подключись к домашнему Wi-Fi</strong>
                <p>Телефон и компьютер должны быть в одной сети.</p>
              </li>
              <li>
                <strong>Установи сертификат дома</strong>
                <p>
                  Скачай сертификат на компьютер и передай его на телефон через AirDrop, кабель или
                  локальный обмен файлами.
                </p>
                <a href={connection.ca} className="button is-light" download>
                  <Download size={16} /> Скачать сертификат
                </a>
                <details>
                  <summary>Как включить доверие</summary>
                  <p>
                    На iPhone установи загруженный профиль в настройках. Затем открой «Основные → Об
                    этом устройстве → Доверие сертификатам» и включи доверие для Pokemon Card
                    Scanner Local.
                  </p>
                  <p>
                    На Android найди «Установка сертификата» в настройках безопасности, выбери
                    сертификат ЦС и открой переданный файл.
                  </p>
                </details>
              </li>
              <li>
                <strong>Считай QR-код и разреши камеру</strong>
                <p>После перезапуска сервера открой новый код на этой странице.</p>
              </li>
            </ol>
          </div>
        </div>
      )}
      <Link href="/scan" className="desktop-camera-link">
        <Camera size={18} /> Сканировать камерой этого устройства <ArrowRight size={16} />
      </Link>
    </article>
  );
}
