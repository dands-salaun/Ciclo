# Meu Ciclo — Guia Simples de Instalação no Celular

Este aplicativo funciona **100% no seu celular**, sem cadastro, sem internet após instalar e sem enviar nenhum dado para fora do seu aparelho.

---

## Como colocar no celular (2 caminhos simples)

> Por regras de segurança do Android e do iPhone, abrir o arquivo `index.html` direto da pasta Downloads bloqueia a instalação e as notificações. Por isso, usamos uma das opções abaixo **apenas na primeira vez** para instalar:

### Opção 1: Pelo Wi-Fi da sua casa (sem publicar na internet)
1. Conecte o computador e o celular na **mesma rede Wi-Fi**.
2. Abra o terminal nesta pasta (`d:\Ciclo`) e rode:
   ```powershell
   python -m http.server 8080
   ```
3. Descubra o IP local do computador (no PowerShell, rode `ipconfig` e veja o número em **Endereço IPv4**, algo como `192.168.1.15`).
4. No navegador do celular, acesse `http://SEU-IP:8080` *(ou se usar Android com cabo USB, pode encaminhar a porta `localhost:8080`)*.
   > Nota: Alguns celulares exigem HTTPS para o botão automático de "Instalar" e notificações do navegador. Se preferir tudo liberado de primeira, use a Opção 2 abaixo.

### Opção 2: Link gratuito e privado (Recomendado para Android e iPhone)
Como o site não tem servidor nem banco de dados, o link entrega **apenas o caderno em branco** para o seu celular. Tudo o que você escrever fica guardado **somente dentro do seu aparelho**.

1. Suba esta pasta (`d:\Ciclo`) em um serviço gratuito de páginas estáticas, como:
   * **Netlify Drop** (`app.netlify.com/drop` — basta arrastar a pasta `d:\Ciclo`), ou
   * **Cloudflare Pages**, ou **GitHub Pages** (repositório privado no Cloudflare Pages funciona sem link público fácil de achar).
2. Abra o link gerado (`https://...`) no navegador do celular:
   * **Android (Chrome):** Toque em **⋮** (menu) → **"Instalar aplicativo"** (ou **"Adicionar à tela inicial"**).
   * **iPhone (Safari):** Toque no botão **Compartilhar** (quadrado com seta para cima) → **"Adicionar à Tela de Início"**.
3. Pronto! Depois de instalado, você pode usar normalmente **mesmo em modo avião**.

---

## Dicas de Uso e Segurança

* **Bloqueio por PIN:** Em **Ajustes → Bloqueio por PIN**, você pode criar uma senha de 4 números. Quando ativada, todos os seus registros ficam criptografados dentro do celular.
* **Lembretes que nunca falham:** Em **Ajustes**, toque em **"Agendar próximo aviso no celular"** para criar um lembrete direto na agenda nativa do aparelho (100% offline).
* **Backup antes de trocar de celular:** Em **Ajustes → Cópia de Segurança**, toque em **"Salvar Backup"** e guarde o arquivo gerado no seu WhatsApp pessoal ou e-mail.
