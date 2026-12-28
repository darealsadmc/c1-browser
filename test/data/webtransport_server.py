"""A WebTransport server for test/channels.test.js. Needs aioquic.

Prints its port and the hash of its certificate, then answers every datagram with "echo:" and every stream with "answer:" in front.
"""
import asyncio
import datetime
import hashlib
import ipaddress
import json
import os
import tempfile

from aioquic.asyncio import QuicConnectionProtocol, serve
from aioquic.h3.connection import H3_ALPN, H3Connection
from aioquic.h3.events import DatagramReceived, HeadersReceived, WebTransportStreamDataReceived
from aioquic.quic.configuration import QuicConfiguration
from aioquic.quic.events import ProtocolNegotiated
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec


def certificate():
    # Chromium accepts a certificate by its hash only if it lasts less than two weeks and uses P-256.
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "localhost")])
    now = datetime.datetime.now(datetime.timezone.utc)
    names = x509.SubjectAlternativeName([x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))])
    made = (
        x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=9)).add_extension(names, critical=False).sign(key, hashes.SHA256())
    )
    return key, made


class Echo(QuicConnectionProtocol):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.http = None
        self.streams = {}

    def quic_event_received(self, event):
        if isinstance(event, ProtocolNegotiated):
            self.http = H3Connection(self._quic, enable_webtransport=True)
        if self.http is None:
            return
        for e in self.http.handle_event(event):
            if isinstance(e, HeadersReceived):
                self.http.send_headers(e.stream_id, [(b":status", b"200"), (b"sec-webtransport-http3-draft", b"draft02")])
            elif isinstance(e, DatagramReceived):
                self.http.send_datagram(e.stream_id, b"echo:" + e.data)
            elif isinstance(e, WebTransportStreamDataReceived):
                text = self.streams[e.stream_id] = self.streams.get(e.stream_id, b"") + e.data
                if e.stream_ended:
                    self._quic.send_stream_data(e.stream_id, b"answer:" + text, end_stream=True)
        self.transmit()


async def main():
    key, made = certificate()
    settings = QuicConfiguration(alpn_protocols=H3_ALPN, is_client=False, max_datagram_frame_size=65536)
    with tempfile.TemporaryDirectory() as folder:
        cert, private = os.path.join(folder, "cert.pem"), os.path.join(folder, "key.pem")
        with open(cert, "wb") as f:
            f.write(made.public_bytes(serialization.Encoding.PEM))
        with open(private, "wb") as f:
            f.write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        settings.load_cert_chain(cert, private)
    server = await serve("127.0.0.1", 0, configuration=settings, create_protocol=Echo)
    port = server._transport.get_extra_info("sockname")[1]
    print(json.dumps({"port": port, "hash": list(hashlib.sha256(made.public_bytes(serialization.Encoding.DER)).digest())}), flush=True)
    await asyncio.Event().wait()


asyncio.run(main())
