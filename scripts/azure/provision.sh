#!/usr/bin/env bash
# Create the Azure side of the deployment — the same shape as the evroc VM in docs/deploy-evroc.md:
# one Ubuntu VM, Docker, the compose file from this repo, and a public IP that Caddy can get a
# Let's Encrypt certificate on.
#
#   az login --tenant <tenant>
#   scripts/azure/provision.sh
#
# Nothing here is provider-specific inside the runtime: the image, compose.yaml, Caddyfile and the
# three environment contracts (SESSION_VERIFY_URL, DATABASE_URL, PUBLIC_ORIGIN) are the same ones
# the evroc VM runs. This script only creates the hosts they sit on (docs/promptplay-platform.md §3).
#
# Idempotent-ish: every step is a `create` that Azure answers with the existing object, so a rerun
# after a half-finished attempt is safe. It stops before the parts that cost money the second time
# (a VM that already exists is left alone).
set -euo pipefail

RG="${FYELAN_AZ_RG:-rg-fyelan}"
LOCATION="${FYELAN_AZ_LOCATION:-swedencentral}"
VM="${FYELAN_AZ_VM:-fyelan-game}"
IP_NAME="${FYELAN_AZ_IP:-fyelan-game-ip}"
NSG="${FYELAN_AZ_NSG:-fyelan-game-nsg}"
VNET="${FYELAN_AZ_VNET:-fyelan-game-vnet}"
SUBNET="${FYELAN_AZ_SUBNET:-fyelan-game-subnet}"
# 2 vCPU / 8 GB — the same class as the evroc a1a.s. B2s_v2 is the smallest size that stays
# unrestricted in this subscription (B1s/B1ms are not offered here).
SIZE="${FYELAN_AZ_SIZE:-Standard_B2s_v2}"
ADMIN="${FYELAN_AZ_ADMIN:-ubuntu}"
KEY="${FYELAN_SSH_KEY:-$HOME/.ssh/id_ed25519.pub}"

echo "subscription: $(az account show --query name -o tsv)"
echo "resource group: $RG ($LOCATION)"

az group create --name "$RG" --location "$LOCATION" -o none

# A public IP is its own object on evroc too, and the VM references it (docs/deploy-evroc.md §2).
az network public-ip create --name "$IP_NAME" --resource-group "$RG" --location "$LOCATION" \
  --allocation-method Static --sku Standard --zone 1 -o none

# Caddy is the only thing exposed: 80 for the ACME HTTP-01 challenge, 443 for HTTPS/WebSocket.
# 22 is SSH; nothing else is published, and the runtime container publishes no port at all.
az network nsg create --name "$NSG" --resource-group "$RG" --location "$LOCATION" -o none
az network nsg rule create --nsg-name "$NSG" --resource-group "$RG" --name allow-ssh \
  --priority 100 --direction Inbound --access Allow --protocol Tcp --destination-port-ranges 22 -o none
az network nsg rule create --nsg-name "$NSG" --resource-group "$RG" --name allow-web \
  --priority 110 --direction Inbound --access Allow --protocol Tcp --destination-port-ranges 80 443 -o none

if az vm show --resource-group "$RG" --name "$VM" -o none 2>/dev/null; then
  echo "vm $VM already exists, leaving it alone"
else
  # --nsg-rule NONE: the default rule set opens 22 only, which is not enough — the NSG above is the
  # one this deployment needs, and it gets attached to the NIC right after.
  az vm create --resource-group "$RG" --name "$VM" \
    --image Canonical:ubuntu-24_04-lts:server:latest \
    --size "$SIZE" --location "$LOCATION" \
    --admin-username "$ADMIN" \
    --ssh-key-values "$(cat "$KEY")" \
    --public-ip-address "$IP_NAME" \
    --nsg-rule NONE \
    --vnet-name "$VNET" --subnet "$SUBNET" \
    --os-disk-name "$VM-boot" --os-disk-size-gb 30 --storage-sku StandardSSD_LRS -o none
fi

# The NIC carries the NSG. `az vm create` makes its own (empty, deny-all) group when --nsg-rule NONE
# is used, so swap it for the one built above.
NIC="$(az vm show --resource-group "$RG" --name "$VM" --query 'networkProfile.networkInterfaces[0].id' -o tsv)"
az network nic update --resource-group "$RG" --name "$(basename "$NIC")" \
  --network-security-group "$NSG" -o none

# The group `az vm create` made is now referenced by nothing and has no rules; leaving it behind
# makes the resource list look like two security groups are in play.
if [ "$(az network nic show --resource-group "$RG" --name "$(basename "$NIC")" \
        --query 'networkSecurityGroup.id' -o tsv)" != "$(az network nsg show --resource-group "$RG" \
        --name "$NSG" --query id -o tsv)" ]; then
  echo "WARN: NIC is not attached to $NSG yet — Azure is still propagating; rerun to finish" >&2
else
  az network nsg delete --resource-group "$RG" --name "${VM}NSG" -o none 2>/dev/null || true
fi

PUBLIC_IP="$(az network public-ip show --resource-group "$RG" --name "$IP_NAME" --query ipAddress -o tsv)"
echo "public IP: $PUBLIC_IP"
echo
echo "next:"
echo "  1. create the A record for play.fyelan.com -> $PUBLIC_IP (Cloudflare, DNS only / grey cloud)"
echo "  2. ssh $ADMIN@$PUBLIC_IP, then run the steps in docs/deploy-azure.md §3"
