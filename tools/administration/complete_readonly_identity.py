#!/usr/bin/env python3
"""Transfer public CSRs/certificates only; private keys never leave their hosts."""
import subprocess

OPTIONS = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
           "-o", "UpdateHostKeys=no", "-o", "ConnectTimeout=6"]
ROOT = "$HOME/.local/share/worldspeaker/production/administration"


def ssh(host, command, data=None):
    return subprocess.run(["ssh", *OPTIONS, host, command], input=data,
                          capture_output=True, check=True).stdout


def transfer(source, destination, name):
    data = ssh(source, f'cat "{ROOT}/{name}"')
    if not data.startswith(b"-----BEGIN ") or len(data) > 16384:
        raise ValueError("Invalid public identity material")
    # Do not overwrite an interrupted or pre-existing provisioning result.
    ssh(destination, f'umask 077; set -C; cat > "{ROOT}/{name}"', data)


transfer("gateway-host", "server-host", "client.csr")
ssh("server-host", f'umask 077; cd "{ROOT}" && openssl x509 -req -in client.csr -CA ca.pem -CAkey ca.key '
    '-set_serial 2 -days 90 -extfile certificate.conf -extensions client -out client.pem 2>/dev/null '
    '&& openssl verify -CAfile ca.pem -purpose sslclient client.pem')
transfer("server-host", "gateway-host", "client.pem")
transfer("server-host", "gateway-host", "ca.pem")
for host in ["server-host", "gateway-host"]:
    ssh(host, f'cd "{ROOT}" && openssl verify -CAfile ca.pem -purpose sslclient client.pem')
print("Client certificate signed and verified on both hosts; no private keys transferred.")
