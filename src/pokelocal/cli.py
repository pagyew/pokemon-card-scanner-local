"""Local command and onboarding for phone cameras."""
import argparse
import datetime as dt
import ipaddress
import os
from pathlib import Path
import secrets
import socket
import ssl
import threading
import webbrowser
from importlib.metadata import version

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID


def local_ip():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        try:
            sock.connect(("192.0.2.1", 9))
            return sock.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def default_data():
    return Path(os.environ.get("POKELOCAL_DATA", Path.home() / ".local/share/pokelocal")).expanduser()


def private_write(path, data):
    with os.fdopen(os.open(path, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600), "wb") as file:
        file.write(data)


def certificates(directory, ip):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    ca_file, ca_key = directory / "pokelocal-ca.crt", directory / "ca.key"
    leaf, leaf_key = directory / "server.crt", directory / "server.key"
    pem = serialization.Encoding.PEM
    now = dt.datetime.now(dt.timezone.utc)
    def name(label):
        return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, label)])
    def build(subject, issuer, pub, days):
        return (x509.CertificateBuilder().subject_name(subject).issuer_name(issuer)
                .public_key(pub).serial_number(x509.random_serial_number())
                .not_valid_before(now - dt.timedelta(minutes=5)).not_valid_after(now + dt.timedelta(days=days)))
    def keybytes(key):
        return key.private_bytes(pem, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    if not ca_file.exists() and not ca_key.exists():
        key = ec.generate_private_key(ec.SECP256R1())
        subject = name("Pokemon Card Scanner Local - personal CA")
        certificate = (build(subject, subject, key.public_key(), 3650)
                       .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
                       .add_extension(x509.KeyUsage(False, False, False, False, False, True, True, None, None), critical=True)
                       .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
                       .sign(key, hashes.SHA256()))
        private_write(ca_key, keybytes(key))
        ca_file.write_bytes(certificate.public_bytes(pem))
    issuer = x509.load_pem_x509_certificate(ca_file.read_bytes())
    signing_key = serialization.load_pem_private_key(ca_key.read_bytes(), password=None)
    sk = ec.generate_private_key(ec.SECP256R1())
    ips = {ipaddress.ip_address(ip), ipaddress.ip_address("127.0.0.1")}
    names = [x509.DNSName("localhost")] + [x509.IPAddress(addr) for addr in sorted(ips, key=str)]
    cert = (build(name("Pokemon Card Scanner Local"), issuer.subject, sk.public_key(), 180)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.SubjectAlternativeName(names), critical=False)
            .add_extension(x509.ExtendedKeyUsage([x509.oid.ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(signing_key.public_key()), critical=False)
            .sign(signing_key, hashes.SHA256()))
    private_write(leaf_key, keybytes(sk))
    leaf.write_bytes(cert.public_bytes(pem))
    return ca_file, leaf, leaf_key


def main():
    parser = argparse.ArgumentParser(description="Сканер Pokémon TCG для домашней сети")
    parser.add_argument("--data-dir", type=Path, default=default_data())
    parser.add_argument("--ip", help="IPv4 компьютера в домашней сети")
    parser.add_argument("--port", type=int, default=8787, help="HTTPS для телефона")
    parser.add_argument("--desktop-port", type=int, default=8786, help="HTTP только на компьютере")
    parser.add_argument("--open", action="store_true", help="Открыть страницу на компьютере")
    parser.add_argument("--offline", action="store_true", help="Использовать только локальный кэш эталонов")
    args = parser.parse_args()
    from .server import Application, make_server
    ip = str(ipaddress.IPv4Address(args.ip or local_ip()))
    base = args.data_dir.expanduser()
    ca, cert, key = certificates(base / "tls", ip)
    token = secrets.token_urlsafe(32)
    release = version("pokemon-card-scanner-local")
    phone = f"https://{ip}:{args.port}/?v={release}#pair={token}"
    desktop = f"http://127.0.0.1:{args.desktop_port}"
    app = Application(base, token=token, phone=phone, ca=ca, offline=args.offline)
    local = make_server("127.0.0.1", args.desktop_port, app, local=True)
    try:
        lan = make_server(ip, args.port, app, local=False)
    except OSError:
        local.server_close()
        raise
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    tls.load_cert_chain(cert, key)
    lan.socket = tls.wrap_socket(lan.socket, server_side=True)
    thread = threading.Thread(target=lan.serve_forever, daemon=True)
    thread.start()
    app.start_warmup()
    print(f"Компьютер: {desktop}\nПодключение телефона и QR: {desktop}/#connect\nСертификат для телефона: {ca}", flush=True)
    if args.open:
        webbrowser.open(desktop)
    try:
        local.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        lan.shutdown()
        lan.server_close()
        local.server_close()


if __name__ == "__main__":
    main()
