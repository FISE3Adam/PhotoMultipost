#!/usr/bin/env bash
set -euo pipefail

# Couleurs pour la lisibilité
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
NC='\033[0m'

echo -e "${BLUE}=== Installation automatisée de Antigravity CLI (agy) & Mistral Vibe CLI (vibe) ===${NC}"

# 1. Mise à jour du système et prérequis
echo -e "\n${YELLOW}[1/4] Mise à jour des paquets système et installation des prérequis...${NC}"
if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update -y
    sudo apt-get install -y curl ca-certificates git
else
    echo "Gestionnaire apt-get non détecté : assure-toi que curl et git sont installés."
fi

# 2. Installation de Google Antigravity CLI (agy)
echo -e "\n${YELLOW}[2/4] Installation de Google Antigravity CLI (agy)...${NC}"
curl -fsSL https://antigravity.google/cli/install.sh | bash

# 3. Installation de Mistral Vibe CLI (vibe)
echo -e "\n${YELLOW}[3/4] Installation de Mistral Vibe CLI (vibe)...${NC}"
curl -LsSf https://mistral.ai/vibe/install.sh | sh

# 4. Ajout de ~/.local/bin au PATH si absent
echo -e "\n${YELLOW}[4/4] Vérification du PATH...${NC}"
export PATH="$HOME/.local/bin:$PATH"
if ! grep -q 'export PATH="$HOME/.local/bin:$PATH"' "$HOME/.bashrc" 2>/dev/null; then
    echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$HOME/.bashrc"
    echo -e "${GREEN}~/.local/bin ajouté à ~/.bashrc${NC}"
fi

# Vérification des installations
echo -e "\n${BLUE}=== Vérification ===${NC}"
if command -v agy >/dev/null 2>&1; then
    echo -e "${GREEN}✔ agy installé : $(agy --version 2>/dev/null || echo 'OK')${NC}"
else
    echo -e "${YELLOW}⚠ agy installé mais pas encore dans le PATH actuel. Lance : source ~/.bashrc${NC}"
fi

if command -v vibe >/dev/null 2>&1; then
    echo -e "${GREEN}✔ vibe installé : $(vibe --version 2>/dev/null || echo 'OK')${NC}"
else
    echo -e "${YELLOW}⚠ vibe installé mais pas encore dans le PATH actuel. Lance : source ~/.bashrc${NC}"
fi

echo -e "\n${GREEN}Installation terminée !${NC}"
echo "Pour activer les commandes dans ce terminal :"
echo "  source ~/.bashrc"
echo ""
echo "Prochaines étapes manuelles :"
echo "  1. Lancer 'agy' une première fois pour connecter ton compte Google (ou configurer GEMINI_API_KEY)."
echo "  2. Configurer ta clé API Mistral (console.mistral.ai) pour 'vibe'."