# Déploiement sur Raspberry Pi 4 + Cloudflare Tunnel

Objectif : le site tourne sur le Pi, à la maison, et il est joignable en HTTPS
sur `https://ton-domaine` **sans ouvrir aucun port sur la box**. Le programme
`cloudflared` ouvre une connexion sortante vers Cloudflare, qui relaie les visites.

```
Visiteur ──HTTPS──> Cloudflare ──tunnel sortant──> cloudflared (Pi) ──> Node 127.0.0.1:3000
```

Pas de Nginx sur le Pi : le tunnel parle directement à Node. Le HTTPS est géré
par Cloudflare.

Prérequis : un nom de domaine dont les DNS sont gérés par Cloudflare (compte gratuit).

---

## 0. Avant la fin du VPS : sauvegarder

Sur le VPS :

```bash
cd ~/tom-morel && git pull
sudo bash scripts/sauvegarde.sh          # crée ~/cabinet-AAAA-MM-JJ.tgz
```

Puis, depuis Windows (PowerShell), rapatrier l'archive :

```powershell
scp utilisateur@IP_DU_VPS:~/cabinet-*.tgz $HOME\Documents\
```

Garde-la précieusement : c'est la base, les couvertures, les emplois du temps et le `.env`.
Refais une sauvegarde juste avant l'arrêt du VPS, c'est celle-là qui compte.

## 1. Préparer le Pi

1. Avec **Raspberry Pi Imager**, flasher une carte SD (ou mieux, un SSD USB) avec
   **Raspberry Pi OS Lite (64-bit)**.
2. Dans les réglages de l'Imager : nom d'hôte `cabinet`, utilisateur, mot de passe,
   **activer SSH**, Wi-Fi si besoin.
3. Démarrer le Pi, puis depuis Windows : `ssh utilisateur@cabinet.local`
4. Mettre à jour :

```bash
sudo apt update && sudo apt full-upgrade -y && sudo apt install -y git
```

## 2. Récupérer le code

```bash
git clone https://github.com/lucienmorel/tom-morel.git ~/tom-morel
cd ~/tom-morel
```

(Si le dépôt devient privé un jour : créer une clé avec `ssh-keygen -t ed25519`, l'ajouter dans
GitHub → dépôt → Settings → Deploy keys, et cloner avec `git@github.com:lucienmorel/tom-morel.git`.)

## 3. Installer l'application (sans Nginx)

```bash
sudo NGINX=0 bash deploy/install.sh
```

Le script installe Node 22, crée l'utilisateur `cabinet`, copie le code dans
`/opt/cabinet-lecture`, installe les dépendances et démarre le service.

## 4. Restaurer les données du VPS

Depuis Windows, envoyer la sauvegarde sur le Pi :

```powershell
scp $HOME\Documents\cabinet-AAAA-MM-JJ.tgz utilisateur@cabinet.local:~/
```

Sur le Pi :

```bash
cd ~/tom-morel
sudo bash scripts/restauration.sh ~/cabinet-AAAA-MM-JJ.tgz
```

Puis passer les cookies en mode sécurisé (le site sera servi en HTTPS par Cloudflare) :

```bash
sudo sed -i 's/^COOKIE_SECURE=.*/COOKIE_SECURE=1/' /opt/cabinet-lecture/.env
sudo systemctl restart cabinet-lecture
curl -sI http://127.0.0.1:3000/ | head -1      # doit répondre (200 ou 302)
```

(Si tu pars de zéro sans sauvegarde : `sudo -u cabinet node /opt/cabinet-lecture/scripts/create-admin.js tadj`.)

## 5. Créer le tunnel Cloudflare

1. Tableau de bord Cloudflare → **Zero Trust** → **Networks → Connectors → Cloudflare Tunnels**
   → **Create a tunnel** → type **Cloudflared** → nom : `cabinet-pi`.
2. Choisir **Debian / arm64**. Cloudflare affiche les commandes d'installation de
   `cloudflared` et une commande `sudo cloudflared service install <JETON>`.
   Les copier-coller sur le Pi, dans l'ordre.
3. Étape suivante, ajouter une route d'application publiée (**Published application** /
   *Public hostname*) :
   - Sous-domaine / domaine : par ex. `cabinet` · `ton-domaine.fr`
   - Service : **HTTP** · URL : `localhost:3000`
4. Enregistrer. Dans la liste, le tunnel doit passer à **Healthy**.

Le site répond sur `https://cabinet.ton-domaine.fr`. Rien n'est ouvert sur la box.

`cloudflared` est installé comme service : il redémarre tout seul avec le Pi.

```bash
sudo systemctl status cloudflared
```

### Position des visiteurs (détection du partage des codes)

Sur le Pi, c'est Cloudflare qui donne la position de chaque visiteur (pas besoin de base locale) :

1. Tableau de bord Cloudflare → ton domaine → **Rules → Settings** (ou *Transform Rules →
   Managed Transforms*) → activer **Add visitor location headers**.
2. Sur le Pi, dans `/opt/cabinet-lecture/.env`, ajouter la ligne `GEO_CLOUDFLARE=1`, puis
   `sudo systemctl restart cabinet-lecture`.
3. Après une visite, Administration → Comptes doit indiquer « géolocalisation : en-têtes
   Cloudflare, position reçue pour la dernière fois le… ». Si c'est écrit « aucune position
   reçue », l'étape 1 n'est pas active.

## 6. Mises à jour ensuite

Après un `git push` depuis Windows :

```bash
cd ~/tom-morel && sudo bash MAJ.sh
```

Même script que sur le VPS : `MAJ.sh` ne touche pas à Nginx, il marche donc tel quel sur le Pi.

## 7. Sauvegarde automatique sur le Pi (recommandé)

Une carte SD finit toujours par lâcher. Sauvegarde quotidienne à 3 h, 14 jours conservés :

```bash
sudo mkdir -p /var/backups/cabinet
sudo tee /etc/cron.d/cabinet-sauvegarde >/dev/null <<'CRON'
0 3 * * * root bash /home/UTILISATEUR/tom-morel/scripts/sauvegarde.sh /var/backups/cabinet/cabinet-$(date +\%F).tgz >/dev/null && find /var/backups/cabinet -name '*.tgz' -mtime +14 -delete
CRON
```

(Remplacer `UTILISATEUR`.) Copier de temps en temps ces archives ailleurs que sur le Pi.

## Dépannage

| Symptôme | Piste |
|---|---|
| `$'\r': command not found` | fichier .sh enregistré en fins de ligne Windows ; le `.gitattributes` l'évite, refaire `git pull` |
| Tunnel « Down » | `sudo journalctl -u cloudflared -n 50` |
| Erreur 502 côté Cloudflare | Node arrêté : `sudo journalctl -u cabinet-lecture -n 50` |
| Connexion qui ne « tient » pas | `COOKIE_SECURE=1` sans HTTPS, ou l'inverse : vérifier le `.env` |
