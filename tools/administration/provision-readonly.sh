#!/bin/sh
# Run on the specified service host. Creates new identities, never overwrites.
set -eu
umask 077
role=${1:?server or client required}
root="$HOME/.local/share/worldspeaker/production/administration"
test ! -e "$root"
mkdir -m 700 "$root"
cd "$root"
case "$role" in
server)
  cat > certificate.conf <<'EOF'
[req]
distinguished_name=dn
[dn]
[ca]
basicConstraints=critical,CA:TRUE
keyUsage=critical,keyCertSign,cRLSign
[server]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:192.0.2.10
[client]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=clientAuth
EOF
  openssl req -new -x509 -newkey rsa:3072 -nodes -days 365 \
    -subj /CN=WorldspeakerAdministrationCA -config certificate.conf -extensions ca \
    -out ca.pem -keyout ca.key >/dev/null 2>&1
  openssl req -new -newkey rsa:3072 -nodes -subj /CN=VoiceSurvivalReadOnlyAdministration \
    -out server.csr -keyout server.key >/dev/null 2>&1
  openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -set_serial 1 -days 90 \
    -extfile certificate.conf -extensions server -out server.pem >/dev/null 2>&1
  printf 'Server identity prepared; CA and server private keys retained on server-host.\n'
  ;;
client)
  openssl req -new -newkey rsa:3072 -nodes -subj /CN=GatewayZeusReadOnlyAdministration \
    -out client.csr -keyout client.key >/dev/null 2>&1
  printf 'Client identity prepared; client private key retained on gateway-host.\n'
  ;;
*)
  printf 'Unsupported role\n' >&2
  exit 1
  ;;
esac
