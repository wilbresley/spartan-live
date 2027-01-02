<p align="center">
  <img src="site/public/spartan-live.png" alt="Spartan Live" width="150">
</p>

<h1 align="center">Spartan Live</h1>

<p align="center">
  Transmissão de tela no seu próprio servidor, com baixa latência, salas, contas e convites.
</p>

## ✨ O que é

O **Spartan Live** é uma alternativa self-hosted para transmitir a tela e assistir pelo
navegador. O servidor recebe a publicação por RTMPS (ou RTMP na LAN), gera **LL-HLS** e
entrega o vídeo para quem tem permissão. O servidor **não recodifica e não grava**.

Você transmite pelo programa Windows **`SpartanLive.exe`** ou pelo **OBS Studio** —
inclusive no **Linux** e no **macOS**, onde não existe programa nativo do Spartan Live.
Quem assiste só precisa de um navegador.

## 🚀 Destaques

- **Self-hosted:** roda no seu Linux com Docker Compose; nada de serviço de terceiros.
- **Baixa latência:** cerca de **5 segundos** na rede local, com partes de 100 ms.
- **Sem recodificação:** o servidor só recebe, autentica e distribui o HLS.
- **Salas por URL:** sala principal em `/` e salas extras como `/rpg`.
- **Contas e convidados:** admin, usuários com senha, convites temporários de 3/6/12/24h
  ou permanentes, e link de primeiro acesso de 24h. O admin administra contas, salas e
  chaves OBS, mas não transmite.
- **Windows + OBS:** captura de tela/janela/áudio pelo `.exe` ou publique pelo OBS com
  uma chave própria por conta, com validade, botão **Visualizar** e guia de configuração
  dentro do site.
- **Do seu jeito:** sua live aparece como **Você**; **Reproduzir todas** deixa a sua de
  fora; arraste os cards para reordenar o grid (ordem local do navegador).
- **Privacidade:** cada instalação gera seus próprios segredos; `.env` e senhas ficam
  fora do git.
- **Interface:** ícone do projeto clicável no cabeçalho/login abre a arte em 512×512;
  GIFs podem ser desligados globalmente; arte de espera do `.exe` virou `cade-a-live.jpeg`.
- **Proteção contra abuso:** rate limit separado para login, publicação, HLS e rotas
  públicas, por cliente real (IP/conta/sessão), sem usar o IP do container do motor como
  chave; scrypt assíncrono, CSP e cabeçalhos de segurança.

## 🧭 Como funciona

```mermaid
flowchart LR
    W["SpartanLive.exe<br/>Windows"] --> M["MediaMTX<br/>RTMPS 1936 / RTMP 1935"]
    O["OBS Studio<br/>Windows, Linux ou macOS"] --> M
    M --> S["Site Spartan Live<br/>login, salas e HLS"]
    S --> B["Navegador<br/>PC e celular"]
```

- **MediaMTX** recebe o RTMP/RTMPS, autentica pela conta/chave e empacota o LL-HLS.
- **Site** cuida de login, salas, convites, chave OBS, chaves de acesso e entrega do HLS.
- **Player** usa o navegador, com modo teatro, grade, volume por pessoa e controles de
  quem está assistindo.
- **Chat temporário por sala:** mensagens com Markdown/HTML colado renderizados com
  segurança, emojis preservados, até 5.000 caracteres e 3 imagens de 15 MB; cada mensagem
  expira sozinha em 6h, nada vai para backup. Tem botão de avisos (pausa 12h), modal
  “Sobre”, datas em mensagens antigas, aviso de nova mensagem sem sobrepor o de live e
  moderadores podem gerar novas senhas e limpar chats das salas a que têm acesso.
- **Versão visível:** o `.exe` mostra `Versão 1.0.0` centralizado no rodapé e avisa a cada
  abertura quando o site tem uma versão mais nova; contas com senha recebem o aviso uma
  vez por versão até confirmar. Convidados nunca veem o aviso nem baixam o programa.
- **Imagens em tela grande:** clicar no ícone do projeto ou em uma imagem do chat abre o
  visualizador compartilhado, com zoom pela roda do mouse, arraste e botão `100%`.

Stack principal: **Node.js 26.15.1** no site, **MediaMTX 1.23.0** no motor, **hls.js
1.7.5** no player e **Python 3.14.11 + PySide6 6.12.1 + FFmpeg 9.1** no `SpartanLive.exe`.
Versão atual: **1.0.0** (`site/VERSION`). A regra de quando subir a versão está no
[AGENTS.md](AGENTS.md).

## 🎥 Transmitir de onde?

| De onde você transmite | Como fazer |
| --- | --- |
| **Windows** | Use o `SpartanLive.exe` (captura de tela, janela, som do PC e microfone) ou o OBS Studio. |
| **Linux** | Use o **OBS Studio**. Não existe `SpartanLive.exe` para Linux; o OBS captura tela/janela/áudio pelo sistema (PipeWire/X11) e publica no mesmo servidor. |
| **macOS** | Use o **OBS Studio**, com a mesma chave e o mesmo endereço RTMPS. |
| **Assistir** | Abra o site no navegador, entre com sua conta ou por um link de convite. |

Para o OBS:

1. Entre no site e abra **Ajustes → Conta → OBS Studio**.
2. Gere ou visualize a chave e copie uma das **duas opções prontas** de servidor/chave.
3. No OBS, use **Serviço Personalizado**, RTMPS na porta **1936** (ou RTMP na **1935**
   apenas na LAN), vídeo **H.264** e áudio **AAC 48 kHz**, uma faixa só.
4. Para fora da LAN, use o domínio com RTMPS; o certificado precisa ser público.

Configurações recomendadas de bitrate, keyframe, OBS e diagnóstico estão na
[documentação técnica](docs/tecnico.md#obs-studio).

## ⚡ Começo rápido

No servidor Linux (Debian/Ubuntu com Docker e `docker compose`):

```sh
git clone https://github.com/wilbresley/spartan-live.git
cd spartan-live
chmod +x *.sh
./instalar.sh
```

O endereço local sai no final: `http://IP-DA-MAQUINA:8097`. Na instalação nova, o admin
é `spartan` e a senha inicial fica em um arquivo `0600` no volume, apagado quando a
senha é definida:

```sh
docker exec spartan-live-site cat /app/data/admin-inicial.txt
```

Para domínio próprio, HTTPS/RTMPS, firewall, salas, atualização e backup, siga a
[documentação técnica](docs/tecnico.md).

## 📚 Documentação

- **[Documentação técnica completa](docs/tecnico.md)** — instalação, `.env`, servidor,
  programa Windows, rede, salas, RTMPS, OBS, preferências, contas, segurança, testes e
  diagnóstico.
- **[Changelog](CHANGELOG.md)** — o que mudou em cada entrega.
- **[Regras do repositório](AGENTS.md)** — build, testes e convenções para quem mexe no
  código.

## 🔒 Segurança

- `.env`, `motor/mediamtx.yml`, `publisher/publish.json` e os dados de contas ficam fora
  do git; cada instalação gera seus próprios segredos.
- As senhas são guardadas com scrypt; as sessões são assinadas e caem ao trocar a senha.
  Senhas novas exigem **12+ caracteres**, fora de uma lista de senhas óbvias e sem conter
  o nome da conta; senhas antigas continuam funcionando até serem trocadas.
- POSTs de navegador com `Origin` de outro site são recusados; clientes nativos (`.exe`,
  OBS) sem `Origin` continuam funcionando. A pasta de dados fica `0700` e os arquivos
  sensíveis `0600`.
- A chave OBS é uma credencial de publicação: fica criptografada para o dono usar
  **Visualizar**, tem validade configurável e pode ser revogada a qualquer momento.
- Para transmitir de fora, use **RTMPS na 1936**. A porta 1935 sem criptografia fica só
  para a LAN e para o `.exe` antigo em transição.
- O rate limit usa o IP real do cliente, a conta ou a sessão — nunca o IP do container do
  motor. Atrás do Nginx Proxy Manager, mantenha **Cache Assets desligado**, buffering e
  timeouts de HLS, `/api/mtx-auth` bloqueado publicamente e `TRUSTED_PROXIES` correto se o
  proxy mudar de host ou o domínio passar pela Cloudflare.
- A senha inicial do admin fica somente em `/app/data/admin-inicial.txt` (`0600`), sem
  cópia no log, e é apagada quando a senha é definida.
- Testes: **159 do site** e **68 do programa**, com CI no GitHub Actions.

---

<p align="center">
  Feito para rodar no seu próprio servidor.
</p>
