# Changelog

## 02/01/2027 — Correção de tela preta com GIFs desligados

- Corrigido erro de inicialização em `app.js`: `guestGoneTimer` e `guestGifIndex` eram acessados por `paintGifPreference()` antes da declaração quando a preferência local de GIFs estava desligada, derrubando o app antes de `boot()` e deixando a página preta. As declarações foram movidas para antes do bloco de inicialização dos GIFs.
- Adicionados os novos módulos do frontend (`chat-notify.mjs`, `chat-time.mjs`, `overlay-stack.mjs` e `image-viewer.mjs`) à lista de arquivos estáticos do servidor, evitando 404 na importação e tela preta ao publicar as melhorias.
- Adicionados testes de regressão para a ordem de inicialização e para todos os imports relativos dos módulos servidos. Suíte do site em **159 testes**.

## 02/01/2027 — Ajustes do chat, visualizador, moderadores e interface

### Chat e avisos

- Texto explicativo do chat com fonte maior (13px) e placeholder simplificado para
  “Escreva uma mensagem...”.
- Cabeçalho do chat com três botões: ativar/desativar avisos por 12h, **?** (modal
  “Sobre o chat” com tempos, limites, formatos e atalhos) e fechar.
- Aviso de nova mensagem no canto superior esquerdo, em faixa própria abaixo do aviso de
  live (sem sobreposição nem empurrão): aparece por 10s, tem cooldown de 15s contado do
  início e ignora mensagens do intervalo, sem fila; clicar abre o chat. Não notifica na
  carga inicial, em mensagem própria nem com o chat aberto. O sino do chat pausa os
  avisos por 12h via `localStorage` e retoma sozinho.
- Mensagem de hoje mostra `HH:mm`; de dias anteriores mostra `dd/mm/aaaa - HH:mm`.
- Administrador e moderador podem limpar chats; o moderador só limpa salas a que tem
  acesso.

### Visualizador de imagens

- Visualizador compartilhado para o ícone do projeto e anexos do chat, sem corte, com
  palco proporcional quase em tela cheia (`94vw × 88dvh`), imagem pequena no tamanho
  natural e imagem grande reduzida para caber.
- Zoom pela roda do mouse (cima aumenta, baixo diminui), arraste quando ampliada e botão
  `100%` quando há zoom para voltar ao ajuste inicial.
- Esc funciona em camadas: com imagem ou “Sobre” aberto pelo chat, o primeiro Esc fecha só
  a camada de cima; o segundo fecha o chat.

### Versão, moderadores e contas

- Aviso de versão e download do `.exe` restritos a contas autenticadas com senha; o
  servidor barra download, aviso e ack para convidados temporários e permanentes;
  `GET /api/version` devolve somente a versão. Botão de baixar azul e continuar verde.
- Cargo adicional de **moderador** (`moderator: boolean` em `users.json`): admin liga/desliga
  em cada conta comum; moderador lista contas, gera **Nova senha** de contas comuns (nunca
  admin/outro moderador) e limpa chats das salas acessíveis, sem criar/excluir contas nem
  mexer em salas, padrões, OBS ou cargos. Revogação vale na hora e ações ficam no log.
- Botão “Novo link” renomeado para **Nova senha**; lista mostra Admin/Moderador/Usuário.
- Modal **Padrões do site** alinhado (checkboxes e textos em grade, botões ajustados).

### Interface e executável

- Corrigido o PIN do menu lateral: lista vazia ou repovoada não desafixa mais; só o clique
  em fixar/desafixar (ou novo navegador) muda a preferência.
- `.exe`: rodapé com versão em faixa própria e centralizada, sem sobrepor os botões;
  cálculo da área de rolagem desconta o rodapé, usa melhor o espaço vertical e não cria
  barras no tamanho padrão.
- Testes: **158 do site** e **68 do programa**. Versão mantida em `1.0.0` (sem release).

## 02/01/2027 — Rodada 3: versão 1.0.0, Chat temporário, clipe e visual

### Versão e avisos

- `site/VERSION` passa a ser a fonte única da versão, começando em **`1.0.0`**; o site
  lê o arquivo em `GET /api/version` e o build do `.exe` embute o mesmo valor.
- O `.exe` mostra `Versão 1.0.0` pequeno no canto inferior e, ao abrir (e após o login se
  o host só for conhecido aí), consulta o site: se houver versão maior, mostra um
  diálogo com botão para abrir o site; sem rede/versão igual, silencioso. Sem auto-update.
- Contas com senha (papel `user`) veem no site um aviso de nova versão uma vez por
  versão até clicar em **Confirmar**; o ack fica em `appNoticeVersion` no `users.json`
  sem alterar a marca da senha. Admin e convidados não recebem o aviso.
- Regra de release documentada em `AGENTS.md` (e no `AGENTS.md` do servidor): `VERSION`
  só muda em commit/push de release ou após confirmação; checkpoint/WIP não bumppa; em
  release, site e `.exe` são regerados com a mesma versão e publicados juntos.

### Chat temporário por sala

- Botão **Chat** fixo no menu esquerdo/drawer mobile com bolinha de não lida; modal
  500×500 centralizado sobre o grid, responsivo, foco no campo, Esc/X/clique fora fecham,
  Enter envia e Shift+Enter quebra linha (respeita IME), scroll inteligente.
- Acesso restrito à sala atual: conta com senha, convidado temporário ou permanente com
  acesso à sala; outra sala não vê. Sem persistência: texto em memória e imagens em
  diretório temporário do container (fora do volume/git/Restic); reiniciar limpa.
- **TTL individual de 6h por mensagem/imagem** (`CHAT_TTL_HOURS`): cada item expira
  sozinho, sem apagar mensagens novas; sem limpeza diária/aviso de dia. Admin tem
  **Limpar chats** em Ajustes → Pessoas com confirmação, apagando texto e imagens de
  todas as salas na hora.
- Até **5.000 caracteres**, **3 imagens por mensagem**, **15 MB por imagem**, JPEG/PNG/WebP/GIF
  por magic bytes (SVG recusado), miniaturas ~50px, lightbox em tamanho real, download,
  colar imagem do clipboard, preview com remover antes de enviar.
- Texto simples na caixa (sem seletor de emoji/botões de formatação), mas Markdown/HTML
  colado é exibido formatado com segurança: `marked 18.4.5 + DOMPurify 3.5.3` no render,
  `Turndown 7.2.5 + plugin GFM 1.0.2` no paste de HTML; sem HTML cru/script, sem imagens
  externas, links `http/https/mailto` com `noopener noreferrer`; emojis Unicode preservados.
- Testes de TTL com relógio fake, isolamento por sala, permissões, limites, magic bytes,
  limpeza admin e endpoints HTTP.

### Clipe, imagem e visual

- **Corrigido o “Salvar clipe”**: os segmentos escolhidos são copiados para uma pasta
  temporária antes do `ffmpeg` (cópia real, não hardlink). O buffer circular continua
  gravando/sobrescrevendo os arquivos originais durante a montagem; antes, o começo do
  MP4 podia receber os segundos finais do fim do buffer e só depois voltar ao começo.
  A cópia congela a ordem antiga→nova, inclusive após o `segment_wrap`.
- Arte de espera do `.exe` trocada de `aguardando-nova-tela.jpg` para
  `assets/cade-a-live.jpeg` (empacotada no build).
- Site usa `spartan-taskbar.png` no cabeçalho/login; clicar no ícone abre lightbox
  512×512 (X/Esc/clique fora fecham).
- Toggle de **GIFs** renomeado e global: desligado, nenhum GIF decorativo aparece nem
  anima (tela vazia feliz/triste, roleta e `#guest-gone-gif`); religar retoma.
- Testes: **149 do site** e **68 do programa**.

## 02/01/2027 — Rodada 2 de segurança: política de senha, Origin e pasta de dados

### Política de senha

- Mínimo de senha nova subiu de 8 para **12 caracteres** (máximo 128), com lista maior
  de senhas óbvias e recusa de senha igual ou que contenha o nome da conta (nome com 4+
  caracteres). Não exige símbolo, número ou maiúscula.
- A regra vale só na criação/troca/redefinição (`setUserPassword`, primeiro acesso, troca
  de senha e CLI). Login continua conferindo apenas o hash scrypt salvo: **senhas
  existentes de 8–11 caracteres continuam funcionando** até o usuário trocá-las; não há
  reset geral.
- Textos e `minlength` de `index.html`, `first-access.mjs`, `users-ui.mjs` e
  `docs/tecnico.md` atualizados para 12.

### CSRF/Origin, permissões e testes

- POSTs de API com `Origin` de outro site recebem 403; requisições sem `Origin` (`.exe`,
  OBS, curl) seguem normalmente e `/api/mtx-auth` fica isento por ser chamada interna do
  motor.
- `/app/data` passa a ser ajustado para `0700` no start (best effort), mantendo arquivos
  sensíveis `0600`.
- Testes do site: **142** (novos casos de senha antiga curta, 11/12 caracteres, senha
  contendo usuário e Origin cruzado); programa Windows segue com **66**.
- Documentação atualizada: `README.md`, `docs/tecnico.md`, `CHANGELOG.md` e
  `/etc/nixos/AGENTS.md`/`RESTAURAR.md` no servidor.

## 28/12/2026 — Segurança, rate limit por cliente, NPM e atualização da stack

### Rate limit e autenticação

- `/api/mtx-auth` deixou de usar o IP do container do motor como chave: falhas de
  `publish` contam pelo `body.ip` (20/min), enquanto `read`/`api`/`metrics`/`pprof`
  nunca entram no bloqueio e continuam liberados para o MediaMTX. Chamadas com
  `X-Forwarded-For` ou de origem não privada são recusadas com 403.
- Rotas do publicador (`/api/viewers`, `/api/share`, `/api/stop`, `/api/claim`,
  `/api/switch`, `/api/thumb`, `/api/publisher/publish-token`) ganharam limite de
  8 falhas/5 min por IP antes do scrypt.
- Login tem 8 falhas/5 min por IP e 20 falhas/15 min por conta; sucesso limpa só a
  conta. HLS ganhou token bucket por sessão/IP (`HLS_RATE_PER_SECOND`, `HLS_BURST`,
  `HLS_IP_RATE_PER_SECOND`, `HLS_IP_BURST`, `HLS_MAX_CONCURRENT`) e limite de upstreams
  simultâneos. Rotas públicas/convites e HLS sem sessão têm bucket de abuso próprio.
- Todos os 429 enviam `Retry-After`. A verificação de senha nas rotas HTTP passou a usar
  scrypt assíncrono, com custo falso para usuário inexistente (sem congelar o event loop
  nem vazar nomes por tempo).
- `TRUSTED_PROXIES` aceita IPv4 e IPv6/CIDR; `obsRequestHost` só aceita
  `X-Forwarded-Host` de proxy confiável; acesso pelo domínio público via Split DNS
  devolve RTMPS 1936 em vez de cair no RTMP local.
- Cabeçalhos completos de CSP, HSTS, Permissions-Policy, COOP/CORP; rejeição de JSON
  nulo/array; timeouts e limite de headers no servidor HTTP.
- A senha inicial do admin não é mais copiada para o log: fica só em
  `/app/data/admin-inicial.txt` (0600) e é apagada quando a senha é definida.

### Nginx Proxy Manager e produção

- Proxy host de `spartanlive.bresley.win`: Cache Assets desligado,
  `proxy_request_buffering off`, `proxy_send_timeout 3600s` e
  `client_max_body_size 2m` somados ao buffering/timeout de HLS já existentes.
- Confirmado o bloqueio público de `/api/mtx-auth` no NPM (403) e o healthcheck
  `{"ok":true,"motor":true}`.
- Documentado que o domínio do site está DNS-only (sem proxy Cloudflare) e que o
  certificado Let's Encrypt já atende Force SSL/HTTP2/HSTS; `TRUSTED_PROXIES` é
  necessário se o NPM mudar de host ou o domínio passar pela Cloudflare.

### Atualizações

- Site: Node `26.15.0` → `26.15.1`, hls.js → `1.7.5`.
- MediaMTX: `1.21.4` → `1.23.0`.
- Publicador: Python `3.12` → `3.14.11`; PySide6 `6.12.1`, NumPy `2.5.5`,
  soxr `1.2.0`, PyInstaller `6.22.3`, PyAudioWPatch `0.2.12.9`,
  FFmpeg estável `9.1` (SHA-256 `b9bbbb3a...4d658fd`). `build.ps1` prefere
  `py -3.14`, `stamp_icon.py` confere o ícone sem Pillow e o `.exe` novo foi
  publicado em `download/SpartanLive.exe`.
- CI no GitHub Actions (Node 26 + Python 3.14), Dependabot e alertas de segurança
  ativados (Dependabot cobre pip, `site/Dockerfile` e actions; MediaMTX/hls.js/FFmpeg
  ficam na conferência manual); script `scripts/backup-data.sh` para backup do volume.
- Testes: **140 do site** e **66 do programa**, mais os dois jobs do CI no GitHub.

## 17/12/2026 — Admin sem transmissão, Chaves OBS, modal de confirmação e títulos

### Admin e OBS

- A conta admin (`spartan`) não publica nem por OBS nem pelo `.exe`; segue logando,
  assistindo e administrando. Chaves OBS antigas do admin deixam de autenticar e a API
  recusa gerar nova.
- O menu OBS do admin vira **Chaves OBS**: lista contas com chave, status, datas e live
  ativa; **Revogar** individual e **Revogar todas**; atualização periódica enquanto aberto.
  A chave secreta dos outros nunca é exibida.

### Interface

- Todos os `window.confirm` nativos do site foram substituídos pelo modal
  `#confirm-pop`, com Cancelar/Confirmar, variante de perigo, Esc/fundo e foco devolvido.
- Os títulos das categorias em Ajustes ficaram centralizados em maiúsculas entre linhas
  vermelhas.
- Diálogo OBS com espaçamento restaurado entre campos, botões e blocos (`#obs-self` e
  `#obs-admin` como colunas flex).
- GIFs da tela vazia voltaram ao tamanho natural, limitados ao espaço do grid, sem
  empurrar o texto nem criar rolagem; continuam centralizando o texto quando desligados.
- Testes: **131 do site** e **66 do programa**.

## 17/12/2026 — Guia do OBS, sessões persistentes, “Você” e grid arrastável

### OBS

- Diálogo **Ajustes → Conta → OBS Studio** ganhou um guia recolhível “Como configurar o
  OBS” com passo a passo, recomendações e link discreto para `docs/tecnico.md`.
- Sessões OBS ativas com expiração ficam em `obs-sessions.json` no volume, sem chave ou
  token, com limite de 512 entradas/64 KiB, gravação atômica `600` e remoção ao encerrar,
  revogar ou expirar. A expiração continua valendo após restart do site; arquivo
  corrompido é ignorado e vira um único `.corrupt`.

### Página e grid

- A própria live aparece como **“Você”** no card e no topo das listas; na audiência, a
  conta assistindo à própria live aparece como **“Você (transmitindo)”**.
- **Reproduzir todas** exclui a própria live; se ela estiver no grid manualmente, não é
  removida nem pausada. Se só houver a própria live, mostra aviso.
- Cada card ganhou botão **Mover** (⋮⋮) para arrastar e reordenar o grid, sem clonar nem
  mover o `<video>` no DOM: usa `order` CSS e animação FLIP curta nos vizinhos. A ordem
  fica no `localStorage` por sala; em foco único/tela cheia o botão some.
- Testes: **129 do site** (inclui `obs-sessions`, `grid-order` e `you` na audiência).

## 17/12/2026 — README vitrine e manual técnico separado

- O `README.md` da raiz virou uma apresentação curta do projeto, com recursos, fluxo,
  tabela de transmissão, começo rápido e links para a documentação.
- O manual técnico completo foi movido para `docs/tecnico.md`, com sumário e link de
  volta para a vitrine.
- Documentado que o servidor é Linux, que o `SpartanLive.exe` é exclusivo do Windows e
  que Linux/macOS podem transmitir pelo OBS Studio com a mesma chave.
- O `AGENTS.md` do NixOS passou a apontar para `docs/tecnico.md` como documentação
  técnica detalhada.

## 17/12/2026 — Chave OBS visualizável, padrões do admin, UX e instância única

### OBS Studio

- A chave agora tem **Visualizar** (guardada criptografada, só o dono vê), validade
  padrão de 7 dias com atalhos de 3h a 1 ano, personalizado (horas/dias/meses/anos)
  e Permanente.
- Gerar nova chave substitui a anterior e derruba a live antiga; chave expirada não
  autoriza publicação e a live ativa é encerrada. Chave antiga vira permanente sem
  Visualizar até gerar uma nova.
- O link de primeiro acesso/redefinição da conta passou de 7 dias para **24 horas**,
  com mensagens e testes ajustados.

### Preferências e interface

- Novo **Padrões do site** para admin: nomes no grid, sons, GIFs, teatro automático e
  contagem de espectadores. O padrão vale para quem não personalizou; preferência local
  do navegador vence; **Usar padrão do admin** limpa só essas cinco escolhas.
- GIFs da tela vazia agora ficam em caixa fixa com o texto ancorado abaixo; com GIFs
  desligados, o texto fica centralizado. Sem opção de “reduzir animações”.
- Ícones de espectadores no grid ficam clicáveis para contas e abrem a lista da live
  sem dar play no quadro.
- Todos os botões de copiar mostram “Copiado!” ou “Não copiou” por alguns segundos.

### Programa Windows

- Mutex nomeado impede duas instâncias do `SpartanLive.exe`; a segunda sai sem mensagem
  e foca/restaura a janela existente, inclusive da bandeja.
- A mensagem de erro de autenticação deixou de ser mascarada pelo aviso genérico
  “A tela mudou”.
- Testes: **121 do site** e **66 do programa**.

## 13/12/2026 — OBS Studio, chave de ingestão e limpeza de exemplos

### OBS Studio

- Nova chave de ingestão por conta, gerada em **Ajustes → Conta → OBS Studio**.
  O servidor guarda só o SHA-256; a chave aparece uma vez.
- O site mostra duas opções prontas: servidor com `?token=` e chave vazia, ou servidor
  terminando em `?token=` e a chave no campo próprio. Nada de editar URL à mão.
- `/api/mtx-auth` aceita a chave OBS no campo `token` do MediaMTX, exige o caminho
  `<sala>/<conta>`, a conta com senha, sem `mustChange`, e a sala liberada.
- Revogar a chave derruba a live da conta. Redefinir a senha também revoga.
- Compartilhamento com convidados e **Encerrar live** agora têm ação por sessão do dono
  no site, para o caso do OBS (que não chama `/api/share` nem `/api/stop`).
- OBS sem miniatura automática; parar pelo OBS entra na reconexão de 90 s. O `.exe` e o
  motor não mudaram.

### Segurança e documentação

- `preparar.sh` e `subir.sh` deixam `.env`, `motor/mediamtx.yml` e
  `publisher/publish.json` com permissão `600`.
- Exemplos de domínio, IP público, IP de LAN e caminho pessoal trocados por
  `spartanlive.example.com`, `203.0.113.10`, `192.168.1.10` e `/home/usuario`.
- Prévia de link das salas usa o endereço aberto no navegador, sem domínio fixo no HTML.
- `.env.example` corrigido (`RTMPS_HOST=` e `RTMPS_PORT=1936` em linhas separadas).

### Testes, validação e deploy

- Site: **117 testes** passando, incluindo chave OBS, duas opções de URL, autorização
  por conta/sala, revogação e compartilhamento.
- Programa: **65 testes** passando; nenhum `.exe` novo foi gerado porque o programa
  Windows não mudou.
- Deploy de produção: commit `aa75d9b`, `spartan-live-site` reconstruído e `healthy`;
  motor não foi reiniciado. `/health` responde `{"ok":true,"motor":true}` e
  `/api/obs` sem sessão responde `401`.
- Porta **1936** validada de fora do container: TCP aberto, TLS 1.3 e certificado
  autorizado para o domínio.
- No servidor, `.env` e `motor/mediamtx.yml` ficaram com permissão `600`. O
  `publisher/publish.json` não existe nessa instalação e não é necessário para o site.

### Hotfix — autenticação do `.exe` após o OBS

- O MediaMTX preenche `token` com o `pass` do RTMP. O ramo novo de OBS passou a tratar
  esse valor como chave OBS e não caía no token curto do `.exe`, recusando toda
  publicação com token.
- `handleMtxAuth` agora tenta a chave OBS e, se não casar, segue para o token curto e
  depois para a senha. Corrige LAN e internet sem `.exe` novo e sem reiniciar o motor.
- Teste de regressão envia o mesmo token em `password` e `token`, simulando o MediaMTX.
- O aviso “A tela mudou” no programa é apenas o texto genérico de `error closing file`;
  o erro real era `authentication failed` e não havia problema de captura.
- Validado em produção em 13/12/2026 após reconstruir somente o site: o `.exe` local
  voltou a transmitir e a live abriu; 117 testes do site passando; motor não reiniciado.

## 13/12/2026 — Salas por URL, RTMPS e ajustes de experiência

### Salas e permissões

- Nova sala principal fixa em `/`, sem slug. As demais usam `/<slug>` e são
  criadas apenas pelo admin; nada é criado de fábrica.
- `rooms.json` novo, memberships em `users.json`, `guest.json` v2 por sala e
  rotas `/api/...` e `/hls/...` escopadas por sala.
- Admin em **Ajustes → Pessoas → Salas**: criar, renomear, abrir, copiar link,
  gerenciar membros, arquivar e restaurar. A principal fica no topo, não pode
  ser arquivada e mostra o botão Arquivar desativado para manter o padrão.
- Usuário com 0 salas cai em “sem acesso”; 1 entra direto; 2+ escolhe. A linha
  **Salas** em Ajustes troca de sala e desativa a atual.
- Painel de membros padronizado em duas colunas: **Conta/Acesso**, nome e papel
  à esquerda e checkbox na coluna fixa à direita.
- Lista de salas do admin alinhada em grade (Sala/Ações), botões com a mesma
  altura; o slug não é repetido na linha (fica no Copiar link).
- Lista de salas do programa mostra só o nome; o `/slug` aparece apenas quando
  duas salas têm exatamente o mesmo nome.

### Convites

- Convite temporário (24h padrão; 3/6/12/24h) e permanente por sala.
- O temporário é **100% manual**: só nasce em **Gerar link**; abrir Ajustes,
  recarregar ou esperar o polling não cria nada. Revogar também não recria.
- Link `/v/<código>` cai na sala dona. Convidado vê só as lives com o opt-in
  correspondente do transmissor.
- Tela cinza para convite vencido/revogado; o temporário e o permanente são
  independentes.

### Programa Windows

- Campo **Servidor ou link da sala**: aceita domínio, IP, porta ou
  `https://domínio/sala`.
- Lista de salas após o login com seletor abaixo do campo, só com o nome e
  botão **↻** para atualizar sem fechar o programa.
- Aviso claro quando a conta tenta transmitir numa sala sem acesso; o
  `ffmpeg` não abre.
- Autologin quando usuário/senha estão salvos, sem popup em falha e sem iniciar
  a live sozinho.
- Roda do mouse corrigida nos menus de tela/som/microfone/qualidade.
- Botão **Conta** com destaque visual; botões de qualidade, Espectadores,
  Salvar clipe e Transmitir/Parar menos arredondados.
- **Parar** envia a sala correta no sinal de encerramento. Na página, a live
  encerrada mostra “Live encerrada. Esta janela fecha em 10s.” e conta 10…1,
  fechando só aquela janela; queda real continua com 90s de reconexão.
- Token curto de publicação no RTMP; a senha não entra no comando do `ffmpeg`.
  O `.exe` novo usa RTMPS para quem vem de fora e RTMP local com token na LAN.
- Build: `build.ps1` tenta atualizar `C:\POGRAMAS\SpartanLive.exe`; se o
  programa estiver aberto, encerra **somente** `SpartanLive`, espera o processo
  sair e repete a cópia por alguns segundos. Se não conseguir, para com erro.

### Site e player

- Menu **Lives** (antes “Imagem”) com **Reproduzir todas**: abre todas as lives
  visíveis na grade e dá play; no celular entra no modo grade.
- “Reproduzir todas” fecha o painel de Ajustes e a camada esmaecida.
- Formulário de criar sala com **Nome da sala** e **Endereço no link**
  (slug) explicado, prefixo visível e preview do link; campo corrigido para
  nomes/endereços longos.
- Correção do clique nas lives (TDZ de `peer.offlineNote`).
- Player, grid, teatro, volume, espectadores e convites mantidos.

### Segurança e infraestrutura

- RTMPS na porta **1936** com certificado Let's Encrypt do NPM; RTMP 1935 fica
  para a transição do `.exe` antigo.
- Volume de certificados do NPM montado no motor; renovação exige reiniciar o
  motor para ler a chave nova.
- `/api/mtx-auth` bloqueado no NPM público; motor continua chamando o site por
  dentro do Docker.
- `.env` com `RTMPS_HOST`/`RTMPS_PORT`; porta 1936 liberada no firewall NixOS;
  port-forward do roteador ainda precisa ser confirmado para quem transmite de
  fora.
- Token de sessão/publicação assinado; senha só no login HTTPS; avisos usam a
  sessão da conta e a sala; logs não guardam senha nem token.
- HTTPS/RTMPS: público usa HTTPS; IP privado/LAN usa HTTP local controlado.

### Testes e entrega

- Site: **111 testes** passando.
- Programa: **65 testes** passando.
- `.exe` novo publicado em `C:\POGRAMAS\SpartanLive.exe` e em
  `download/SpartanLive.exe` no servidor.
- Site de produção reconstruído e saudável; motor não foi reiniciado no deploy
  do site.

### Pendências operacionais

- Liberar/confirmar TCP **1936** no roteador para transmissão RTMPS de fora.
- Todos os transmissores remotos precisam do `.exe` novo; depois fechar a 1935
  para a internet e trocar `rtmpEncryption` para `strict`.
- Apagar a conta temporária do NPM e, se necessário, girar o certificado
  Cloudflare `npm-1`.
- Reiniciar o motor depois da renovação do certificado `npm-3`.
