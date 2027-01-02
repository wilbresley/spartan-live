# Spartan Live — Documentação técnica

[← Voltar para a apresentação](../README.md)

Manual completo de instalação, operação, segurança, OBS, salas, contas e diagnóstico.

## Sumário

- [Componentes](#componentes)
- [Requisitos](#requisitos)
- [Servidor](#servidor)
- [Programa Windows](#programa-windows)
- [Rede](#rede)
- [Página](#página)
- [Salas por URL](#salas-por-url)
- [RTMPS (transmitir de fora)](#rtmps-transmitir-de-fora)
- [OBS Studio](#obs-studio)
- [Preferências e padrão do admin](#preferências-e-padrão-do-admin)
- [Contas](#contas)
- [Segurança](#segurança)
- [Testes](#testes)

Transmissão de tela no próprio servidor. Um programa Windows publica o monitor por RTMPS (ou RTMP na LAN/transição). O site autentica quem assiste e entrega HLS de baixa latência. O servidor não recodifica e não grava. No PC, a caixa Guardar 10 min pode manter só o rolo recente. O OBS Studio também pode publicar no mesmo motor, com uma chave de ingestão por conta.

A versão oficial fica em `site/VERSION` (atualmente `1.0.0`). O site a expõe em `GET /api/version` apenas como `{ "version": "1.0.0" }`; o `.exe` embute o mesmo valor, mostra `Versão 1.0.0` centralizado no rodapé e consulta o site ao abrir (e após o login, se o host só for conhecido aí): se o site estiver com versão maior, mostra um diálogo “nova versão disponível” com botão para abrir o site. Não há auto-update. No site, o aviso de nova versão e o botão de download existem **somente para contas autenticadas com senha definida e sem troca pendente** (`user` ou `admin`); convidados temporários e permanentes nunca veem nem conseguem baixar o `.exe`. O servidor também barra `/download/SpartanLive.exe`, `/api/version/notice` e `/api/version/ack` para convidados e contas sem senha. O aviso aparece uma vez por versão até clicar em **Confirmar**; o ack fica em `appNoticeVersion` no `users.json` e não altera a marca da senha. A regra de quando incrementar `VERSION` está no `AGENTS.md` da raiz: só em commit/push de release ou após confirmação do usuário; checkpoint/WIP não bumppa; em release, site e `.exe` são regerados com a mesma versão.

O programa `.exe` é exclusivo do Windows. Para transmitir do **Linux** ou do **macOS**, use o **OBS Studio**: o servidor é Linux e aceita o OBS como cliente RTMPS/RTMP, com a mesma chave gerada no site.

O atraso esperado na rede local é de cerca de 5 segundos. O servidor retém 120 segmentos de 1 segundo, montados com partes de 100 ms.

## Componentes

| Serviço | Função |
| --- | --- |
| `spartan-live-motor` | [MediaMTX](https://github.com/bluenviron/mediamtx) 1.23.0. Recebe RTMPS na 1936 (e RTMP na 1935 durante a transição) e gera LL-HLS. |
| `spartan-live-site` | Login, proxy do HLS e a página. Escuta 8097 no host e 8080 no container. |
| `publisher` | Programa Windows. O arquivo único é `SpartanLive.exe`. |

O fluxo é: captura da tela, codificação H.264, MPEG-TS local, mux com AAC e envio FLV/RTMPS. O site só libera a lista, o HLS e o download para quem tem sessão. O OBS Studio entra como cliente externo opcional, usando a chave de ingestão da conta; ele não é um serviço do `docker compose`.

## Requisitos

- Debian ou Ubuntu, com Docker e o plugin `docker compose`.
- Windows 10 ou 11, 64 bits, para gerar e rodar o programa.
- Python 3.14.11 na máquina que gera o executável (NumPy 2.5.5, PySide6 6.12.1, soxr 1.2.0, FFmpeg 9.1 fixado com SHA-256).
- Imagem do site: Node 26.15.1 Alpine. Player HLS: hls.js 1.7.5 em `site/public/hls.min.js`.

## Servidor

```sh
sudo apt update
sudo apt install -y git docker.io docker-compose-v2
sudo usermod -aG docker "$USER"
```

Entra de novo na sessão para o grupo `docker` valer.

```sh
git clone https://github.com/wilbresley/spartan-live.git
cd spartan-live
chmod +x *.sh
./instalar.sh
```

`instalar.sh` confere o Docker, executa `preparar.sh` e sobe os containers. `preparar.sh` cria, se ainda não existirem, `.env`, `motor/mediamtx.yml` e `publisher/publish.json`, com senhas novas: a do motor, a de leitura do site e o segredo que o motor manda para o site (`authMethod: http`). O segredo fica só no `.env`: o `docker-compose.yml` o repassa ao motor como `MTX_AUTHHTTPADDRESS`, e o `motor/mediamtx.yml` guarda apenas `authHTTPAddress` vazio. Esses três arquivos ficam fora do git.

Na instalação nova o admin da página é `spartan`, com senha sorteada na primeira subida e gravada somente em `/app/data/admin-inicial.txt` (permissão `0600`, sem cópia no log). Leia com `docker exec spartan-live-site cat /app/data/admin-inicial.txt`; o arquivo é apagado quando a senha é definida. O site exige a troca antes de assistir. As contas ficam em `users.json`, no volume `spartan-viewer`.

```sh
./subir.sh
```

O endereço local sai no final: `http://IP-DESTA-MAQUINA:8097`.

O container do site tem `healthcheck` no `docker-compose.yml`: `docker compose ps` mostra `healthy` enquanto o `GET /health` responder 200. O corpo é `{"ok":true,"motor":true|false}` — o código de status é do site (a página continua servindo com o motor fora do ar de propósito), e `motor` conta se a API do MediaMTX respondeu, com cache de 3 segundos.

Atualizar a página sem apagar o login (a pasta precisa ter sido clonada, com `.git`):

```sh
git pull
docker compose up -d --build spartan-live-site
```

Se a pasta do servidor foi copiada do PC em vez de clonada, não existe `.git` e o `git pull` responde `not a git repository`. Uma vez só, transforma a pasta em clone mantendo o que é local:

```sh
cd /home/usuario/docker/spartan-live
git init -b main
git remote add origin https://github.com/wilbresley/spartan-live.git
git fetch origin
git reset --hard origin/main
git branch --set-upstream-to=origin/main main
```

`git reset --hard` reescreve só os arquivos do repositório. O `.env`, o `motor/mediamtx.yml`, o `publisher/publish.json`, o `download/` e o volume `spartan-viewer` estão no `.gitignore` e ficam como estão — o login e as contas não se perdem. Depois disso, `git pull` funciona normalmente.

Mudança de onde fica o segredo do motor: o `motor/mediamtx.yml` não guarda mais o `MTX_AUTH_SECRET`. O `docker-compose.yml` o repassa ao motor como `MTX_AUTHHTTPADDRESS`, e essa variável vence o que estiver no arquivo. Numa instalação que já existia, o `git pull` sozinho não muda nada. Para o segredo ficar só no `.env`, apague o que vem depois de `authHTTPAddress:` (a linha fica `authHTTPAddress:`), confira se o `.env` tem `MTX_AUTH_SECRET=` e recrie o motor com `docker compose up -d --force-recreate spartan-live-motor`. O `./subir.sh` agora para com uma mensagem clara se o `.env` não tiver esse segredo.

Partes do HLS em 100 ms: o `motor/mediamtx.yml` também não vem do git, então o `git pull` não troca `hlsPartDuration: 200ms` por `hlsPartDuration: 100ms`. Numa instalação que já existia, edite essa linha (ou copie de novo o `motor/mediamtx.yml.example` por cima) e recrie o motor com `docker compose up -d --force-recreate spartan-live-motor`. Para conferir o que o motor está usando de verdade:

```sh
docker compose exec -T spartan-live-site node -e '
const u = process.env.MTX_API_URL;
const a = Buffer.from(process.env.MTX_USER + ":" + process.env.MTX_PASSWORD).toString("base64");
fetch(u + "/v3/config/global/get", { headers: { authorization: "Basic " + a } })
  .then((r) => r.json())
  .then((j) => console.log(j.hlsPartDuration, j.hlsSegmentDuration, j.hlsSegmentCount));'
```

O esperado é `100ms 1s 120`. O `.example` já vem assim; quem instala do zero não precisa mexer.

Trocou arquivos por `scp` (sem git)? Para não misturar os dois jeitos, faça `git fetch origin && git reset --hard origin/main` antes do rebuild, e o próximo deploy volta a ser `git pull`.

Zerar o login apaga o volume e gera senhas novas:

```sh
docker compose down -v
./instalar.sh
```

## Programa Windows

O `SpartanLive.exe` é exclusivo para Windows 10/11. Para Linux ou macOS, use o OBS
Studio na seção [OBS Studio](#obs-studio).

Na pasta do projeto, no PowerShell:

```powershell
winget install --id Python.Python.3.14 -e
New-Item -ItemType Directory -Force publisher\ffmpeg | Out-Null
Invoke-WebRequest -Uri "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip" -OutFile "$env:TEMP\ffmpeg-9.1.zip"
Invoke-WebRequest -Uri "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256" -OutFile "$env:TEMP\ffmpeg-9.1.zip.sha256"
# Confira o SHA-256 publicado antes de extrair (o hash fixado desta build fica registrado no inventário).
Expand-Archive -Force "$env:TEMP\ffmpeg-9.1.zip" "$env:TEMP\ffmpeg-9.1"
Copy-Item "$env:TEMP\ffmpeg-9.1\ffmpeg-9.1-essentials_build\bin\ffmpeg.exe" publisher\ffmpeg\ffmpeg.exe
cd publisher
.\build.ps1
```

O build usa **FFmpeg 9.1** estável (não o `master`), `PySide6 6.12.1`, `NumPy 2.5.5`, `soxr 1.2.0`, `PyAudioWPatch 0.2.12.9` e `PyInstaller 6.22.3`; a conferência do ícone em `stamp_icon.py` é feita sem Pillow. A build do FFmpeg 9.1 essentials usada em 28/12/2026 tem SHA-256 `b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd`; para atualizar, troque a URL e o hash de forma consciente, nunca `latest`.

O Dependabot acompanha `publisher/requirements.txt`, o `site/Dockerfile` e as actions; o `docker-compose.yml` da raiz (MediaMTX) e o `hls.min.js` não são suportados por ele e entram na conferência manual de versões descrita no plano de manutenção.

`build.ps1` instala o empacotador e o PySide6, gera `publisher\dist\SpartanLive.exe`, grava o ícone do projeto e tenta atualizar `C:\POGRAMAS\SpartanLive.exe`. Se esse arquivo estiver travado porque o programa está aberto, o script encerra **somente** o processo `SpartanLive`, espera ele sair e tenta a cópia por alguns segundos; se ainda assim falhar, ele para com erro. O `publish.json` entra no executável só com host e porta: o apelido e a senha são da conta de quem transmite. O campo de servidor sai vazio.

`make_icon.py` regrava `assets\Spartan-Live.ico`. O build usa o ícone que já está no repositório.

Para o botão Download da página, no servidor:

```sh
mkdir -p download
cp /caminho/SpartanLive.exe download/SpartanLive.exe
```

O site entrega só esse arquivo, e só com sessão. No modo celular, antes de baixar, um aviso diz que o programa é só para Windows no PC e pergunta se a pessoa quer baixar mesmo assim. No modo PC o download começa direto.

### Uso

O programa pede apelido, senha da conta, servidor, sala, tela ou janela/jogo, som do PC, microfone e a qualidade. Com a Página marcada, antes de abrir o vídeo ele confere a conta no site: se a senha não conferir, a live nem começa e aparece o aviso de que a conta ou a senha não conferem. O botão **Entrar**, ao lado do campo Senha, confere a conta no site antes: quando a conta confere, apelido, senha, Servidor e Restreamer somem e ficam o botão **Conta · apelido**, no canto de cima à esquerda, e a linha **Sala** com as salas que a conta pode usar. Se o usuário e a senha estiverem salvos, o programa tenta entrar sozinho ao abrir (sem popup em falha) e não inicia a live. O botão Conta tem **Servidor e Restreamer…** (para corrigir o endereço ou desmarcar a Página) e **Sair**. Sair apaga a senha guardada no computador e traz o formulário de volta; com a live no ar, ele pede para parar a transmissão primeiro. Conta ou senha erradas, tentativas demais e servidor fora do ar deixam o formulário à mostra. O padrão é 1080p 60. A janela é Qt 6 (PySide6), sem a barra do Windows, e abre em 580×840 no centro do monitor principal. Arrastar a faixa de cima move a janela. As bordas e os cantos redimensionam pelo próprio Windows. O botão maximizar guarda o tamanho anterior. O programa usa um mutex nomeado do Windows: abrir uma segunda instância não cria outra janela; a instância nova sai sem mensagem e traz a existente para frente, inclusive quando está na bandeja.

O seletor **Tela** abre um painel visual com **miniaturas ao vivo** separadas em duas seções — **Telas** (`Tela 1 — ...`) e **Janelas e Programas** (`Janela: Título (jogo.exe)`) — com campo de busca no topo para filtrar pelo nome ou executável e botão **↻ Atualizar**. Na captura de janela/jogo, o programa usa *Windows Graphics Capture* e esconde a borda amarela com `IsBorderRequired = False`; essa API só existe do Windows 11 (build 20348) em diante. No Windows 10, onde a interface não existe, a janela vai pelo `PrintWindow` (`PW_RENDERFULLCONTENT`, com ponteiro real) para sair sem borda. Antes de escolher, ele faz uma prova de ~1 s com três quadros: se o `PrintWindow` volta com imagem e o custo médio por quadro cabe em dois quadros do fps pedido, a janela vai por ele, sem borda; se volta preto, falha ou passa disso, o WGC assume (aí com a borda amarela, mas sem risco de travar o jogo). A taxa é conferida de novo com a live no ar, em períodos de 2 s: dois períodos seguidos mais de 20% abaixo do fps pedido e o WGC assume sozinho. Isso existe porque no fullhd o quadro pode não caber no intervalo de 60 fps e a transmissão vira taxa variável: o GOP de 60 quadros estica para 1,5 s, as partes do HLS desmontam e o vídeo enrosca para todo mundo. A cópia do quadro para a live usa `BitBlt` quando a janela já tem o tamanho final e `StretchBlt` em `COLORONCOLOR` na redução — no 1080p medido, `HALFTONE` custava 36 a 43 ms por quadro (teto de ~25 fps) contra 16 a 22 ms do `COLORONCOLOR`. A escolha fica guardada por programa em `borda_exes` no `config.json`, e a caixa **Sem a borda amarela**, que aparece só quando o alvo é janela/jogo, força o caminho sem borda. Se o `PrintWindow` parar de dar quadro no meio da live, o WGC volta sozinho para a imagem não ficar preta. Só cai no `PrintWindow` (`PW_RENDERFULLCONTENT`, com ponteiro real) quando o WGC não abre de jeito nenhum, ou quando abre e fica cerca de 1 s sem quadro. Em PC com placa dedicada e iGPU, o WGC abre o Direct3D na dedicada (mais VRAM). A abertura de janela espera até 10 s pelo primeiro horário do ffmpeg; tela inteira continua em 4 s. Ao trocar de tela, de janela ou de qualidade, a sessão anterior é fechada (`IClosable.Close`) antes de soltar o Direct3D. Sem esse fechamento, cada troca deixava as threads e a memória da sessão antiga dentro do Spartan Live. A troca não espera essa limpeza: o ffmpeg anterior é encerrado e a captura nova começa em seguida. O processo de ffmpeg que já morreu é descartado à parte, sem fechar o cano da imagem nem o do som que estão no ar.

No **Som do PC**, a lista abre em **Dispositivos** e, abaixo, **Janelas e programas**, com busca. Além do alto-falante inteiro, há a opção **Som da janela / jogo selecionado**, que usa *WASAPI Application Loopback* (`ActivateAudioInterfaceAsync` com `VAD\Process_Loopback` por `PID`) para capturar apenas o áudio da janela ou jogo que está na imagem. Cada programa da lista é uma linha por processo, lembrada pelo executável, então um programa reaberto do mesmo exe continua sendo seguido. A imagem e o som não se trocam sozinhos: dá para deixar a tela inteira e ouvir só um programa, ou a janela de um jogo e o alto-falante.

Abaixo de 580×840 aparecem barras de rolagem independentes, vertical, horizontal ou as duas, afastadas da borda para o clique pegar a barra e não o redimensionamento. A roda do mouse rola na vertical. Shift e a roda rolam na horizontal. O volume do PC e o do microfone têm medidor. Trocar a qualidade com a live aberta reinicia só o encoder, no mesmo apelido. A página mostra "Trocando qualidade!" e segue na ponta.

Com a live aberta, a faixa de status mostra os dois contadores, mesmo quando um deles é zero. O olho é quem está logado na conta da página. A ampulheta é quem entrou pelo link temporário.

O apelido tem 2 a 24 caracteres: letras minúsculas, números, `_` e `-`, sem acento. Ele é o nome da live **e** o nome da conta no site. Na sala principal o caminho é `<apelido>`; nas salas nomeadas é `<sala>/<apelido>`. O motor exige a conta e a sala; ninguém entra na live de outra pessoa com a senha ou o apelido dela. O que foge disso é limpo no próprio campo: "José" vira `jos`, "Ana" vira `ana`.

O campo Servidor aceita host, `host:porta`, ou um link `https://dominio/sala`. Sem caminho, depois do login o programa lista as salas ativas da conta (0 = sem acesso, 1 = direto, 2+ = seletor) e lembra a última. Com `https://dominio/sala`, ele pré-seleciona e valida. IP privado/LAN avisa o site em `http://IP:8097`; domínio público exige HTTPS e **nunca** cai para HTTP. Quando o site informa RTMPS, a publicação usa `rtmps://dominio:1936`; sem RTMPS, o modo legado usa `rtmp://dominio:1935`.

A caixa **Página** (ligada por padrão) fica no campo Servidor e manda a live para o site dos amigos. A caixa **Restreamer**, na linha de baixo, manda uma cópia se estiver marcada e com um endereço `rtmp://` ou `rtmps://` do [Restreamer](https://github.com/datarhei/restreamer) (Docker datarhei, não Restream.io), sem recodificar. As duas são independentes: as duas, só uma, ou nenhuma. A 1936 é do RTMPS do Spartan Live; o Restreamer precisa de outra porta (por exemplo 1937), senão os dois brigam no mesmo soquete. Esse destino extra não entra no `docker compose` daqui: sobe no Docker de quem usa, com a URL que o próprio Restreamer mostra.

Apelido, senha da conta, servidor, sala (`room`), caixa Página, caixa Restreamer, endereço Restreamer, qualidade, monitor, aparelhos, a caixa **Sem a borda amarela** (`borda`) e a captura que deu certo em cada programa (`borda_exes`) ficam em `%APPDATA%\SpartanLive\config.json`. A senha fica ali criptografada pelo DPAPI do Windows, no campo `password_enc`, com o prefixo `dpapi:v1:` e em base64: só este usuário deste PC abre, e um `config.json` copiado para outro PC ou para outro usuário do Windows não revela a senha. Um `config.json` da versão antiga, com a senha em texto puro em `password`, é migrado na primeira abertura: o texto puro é apagado e entra o `password_enc`. Se o Windows recusar a criptografia, o programa grava a senha vazia, nunca texto puro. O `publish.json` continua só com host e porta do motor, sem conta. O log fica em `%APPDATA%\SpartanLive\spartan.log`, por 30 dias, sem senha e sem token. Em cada início ele anota a build do Windows, as placas DXGI com VRAM e qual seria escolhida para WGC, o modo real (`window` / `ddagrab` / `gdigrab`), o encoder, o alvo (tela ou `exe`/`hwnd`/`pid`), a GPU do WGC ou o motivo do PrintWindow, e nas falhas o tempo de espera, os frames vistos e o detalhe do ffmpeg. A pasta temporária do executável só descompacta o programa.

O som do PC começa no alto-falante padrão, ou no programa salvo se ele ainda estiver aberto. Dá para trocar o dispositivo, o programa ou o microfone com a live aberta. Os dois em "Sem som" deixam a faixa de áudio em silêncio até a pessoa escolher uma fonte, sem parar a live.

Trocar de monitor ou de janela/jogo durante a live reinicia só a captura de vídeo e redireciona o áudio só se o som estiver em "Som da janela / jogo selecionado". A página mostra "Trocando tela!" e segue na ponta. A imagem e o som são independentes: a lista de som abre em Dispositivos e, abaixo, Janelas e programas, com busca. Dá para transmitir a tela inteira e ouvir só um programa. Se o jogo ainda está aberto e a janela some na troca de tela cheia, a live mostra a arte de espera até a janela nova desse mesmo processo ficar estável. Se o programa fecha de verdade, essa janela sai da lista na hora, o campo pede outra tela, o Spartan Live vem para a frente e abre o seletor. A lista se atualiza sozinha enquanto o seletor está aberto. Abrir o programa de novo não volta sozinho para a live: é preciso clicar na janela nova, mesmo que o nome seja igual ao de antes. Minimizar a janela não pede outra tela nem mostra a arte, e a live não passa sozinha para o monitor inteiro. Enquanto a captura moderna da janela está aberta, um instante sem quadro novo repete o último quadro, sem pedir para a janela se redesenhar. Se a imagem fica preta e o programa não está como administrador, ele avisa e oferece abrir de novo elevado. A live sempre sai com faixa de áudio; sem dispositivo e sem microfone, essa faixa leva silêncio, e ligar o som depois não reinicia a transmissão.

Minimizar vai para a bandeja. Parado, o ícone é `assets/Spartan-Live.ico`. Transmitindo, `assets/Spartan-Live-ON.ico`. "Abrir com o Windows, sem iniciar a live" só registra o executável. A live não começa sozinha. Abaixo disso ficam duas caixas, sempre desmarcadas ao abrir o programa: compartilhar com convidados temporários e com convidados permanentes. Cada caixa manda o próprio flag (`guestsTemp` / `guestsPerm`) e libera só o tipo correspondente — a do temporário não mexe no permanente, e vice-versa. Conta com senha (acesso 1) vê todas as lives. Convidado temporário (acesso 2) e permanente (acesso 3) só veem quem marcou a caixa do tipo dele. Se o container do site reiniciar com a live ainda no ar, marque ou desmarque as caixas de novo: o compartilhar fica só na memória do Node. O apelido aceita até 24 caracteres (letras minúsculas, números, `_` e `-`) e fica na mesma linha do campo **Senha**, a senha da conta no site, com o aviso em letra miúda sob cada um. O botão Espectadores abre a lista de quem está nesta live, com apelido e selo, em A–Z, com filtro todos/olho/ampulheta/infinito e rolagem depois de 10 nomes. A caixa **Guardar 10 min** copia o mesmo mux já codificado para um buffer em `%APPDATA%\SpartanLive\replay`, sem recapturar a tela. Com Página ou Restreamer ligados, o botão continua **Transmitir** e o rolo é extra. Sem os dois, o botão vira **Guardar**: a captura é a mesma, mas não sai da máquina. **Salvar clipe** junta os pedaços já fechados e ignora o último, que ainda está sendo escrito — senão o começo do MP4 pode virar 2 ou 3 segundos da ponta atual. Antes de chamar o `ffmpeg`, o programa **copia os segmentos escolhidos para uma pasta temporária** (sem hardlink): o buffer circular continua gravando e sobrescrevendo os arquivos originais enquanto o clipe é montado, e a cópia congela a ordem correta (mais antigo → mais novo), inclusive quando o `segment_wrap` deu a volta. A pasta temporária é apagada no fim, com sucesso ou erro. A arte de espera do `.exe` é `assets/cade-a-live.jpeg` (empacotada no build), usada quando a janela capturada fecha sem encerrar a live.

### Codificação

O encoder usado é o primeiro que responder, nesta ordem: `h264_nvenc`, `h264_amf`, `h264_qsv`, `libx264`. GOP igual à taxa de quadros, sem quadros B, CBR, `bufsize` com o dobro da taxa. No processador, o preset é `veryfast`, e `ultrafast` em 720p 60 e 480p 30.

| Qualidade | Placa | Processador |
| --- | ---: | ---: |
| 1080p 60 | 10 Mbps | 10 Mbps |
| 1080p 30 | 6 Mbps | 6 Mbps |
| 720p 60 | 8 Mbps | 6 Mbps |
| 720p 30 | 5 Mbps | 4 Mbps |
| 480p 30 | 1,5 Mbps | 1,5 Mbps |

A tela entra pelo filtro `ddagrab`, o monitor inteiro, com o ponteiro real. Se o monitor for maior que a qualidade escolhida e couber em 4K (3840×2160), a placa reduz o quadro para 1080p ou 720p antes de copiá-lo. Monitor acima de 4K continua sendo reduzido na memória. Se o `ddagrab` não abrir, usa `gdigrab`. A janela entra encaixada nesse quadro. Quando o tamanho dela muda, inclusive ao ir para tela cheia, a live espera 3 segundos com a medida parada e encaixa a janela inteira de novo, sem trocar a resolução da transmissão. Em modo janela/jogo, os quadros BGRA entram por um *named pipe* (`\\.\pipe\spartan-vid-...`) com `-use_wallclock_as_timestamps 1` para o mesmo processo isolado de vídeo. O vídeo segue sozinho em MPEG-TS. O som do PC (ou o som isolado do processo da janela/jogo) e o microfone são lidos no Windows, reamostrados com soxr para 48 kHz estéreo, somados em ponto flutuante e entregues em blocos de 20 ms. O segundo processo copia o vídeo e grava AAC a 160 kbps. O deslocamento na junção é zero.

O player abre em `lowLatencyMode` e deixa a distância da borda ao próprio manifesto (`PART-HOLD-BACK`): com `liveSyncDuration` fixo em 1,5 s, um quadro atrasado já jogava o vídeo para o modo de recuperação e o som pipocava. Ficam `maxLiveSyncPlaybackRate` 1,05 (encosta na borda aos poucos, sem cortar o som), `backBufferLength` 30 segundos de rolagem para trás e `maxAudioFramesDrift` 10.

## Rede

| Porta | Uso | Na internet |
| --- | --- | --- |
| 443 | Página atrás de um proxy HTTPS | Sim |
| 8097 | Página direta | Só na rede local |
| 1935 | RTMP legado do programa | Só durante a transição; depois feche para a internet |
| 1936 | RTMPS do programa | Sim, para quem transmite de fora |
| 8888, 9997 | HLS e API do MediaMTX | Não. Só entre os containers |

Quem assiste de fora usa o domínio na 443. O proxy precisa disto. Sem `proxy_buffering off` o HLS atrasa, e sem `X-Forwarded-Proto` o cookie de sessão em HTTPS sai sem a marca Secure.

```nginx
proxy_pass http://192.168.1.10:8097;
proxy_http_version 1.1;
proxy_buffering off;
proxy_request_buffering off;
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
client_max_body_size 2m;
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

Troque `192.168.1.10` pelo IP do host na rede local. Dentro de um container, `127.0.0.1` é o próprio container. No Nginx Proxy Manager, esses comandos vão na configuração avançada do domínio; mantenha **Cache Assets desligado** nesse proxy host, senão `app.js`/`hls.min.js` podem ficar em cache por 30 minutos após uma atualização. O bloqueio público de `/api/mtx-auth` deve existir no NPM (no domínio do site ou no custom `server_proxy.conf`); o motor continua chamando o site por dentro do Docker. O `X-Forwarded-For` precisa usar `$proxy_add_x_forwarded_for` e o site confia no IP de origem do NPM (gateway padrão do Docker ou `TRUSTED_PROXIES`).

O proxy laranja do Cloudflare encaminha HTTP e HTTPS. RTMPS vai no DNS direto, sem esse proxy, com a TCP 1936 encaminhada no roteador. Se um dia o DNS virar laranja, use um subdomínio DNS-only só para o RTMPS.

## Página

Depois do apelido, o navegador pergunta se a pessoa quer ver no modo PC ou no modo celular. A escolha fica no `localStorage`. Em Ajustes, o botão mostra o outro modo: no PC aparece Modo Mobile; no celular, Modo PC.

Os dois modos usam o mesmo player. A casca muda.

No PC, a faixa de cima tem o menu ☰, o logo, o nome Spartan Live, quantos estão ao vivo e a engrenagem. Espectadores, Gerar link, teatro, tela cheia da grade e Sair ficam dentro da engrenagem. Ela abre um painel da direita até o meio da tela, com o mesmo desenho dos ajustes do celular. A troca de senha é um modal no centro, com senha atual, nova, repetição e o botão Trocar senha.

O ☰ abre a lista de lives da esquerda para dentro, por cima do grid, com 220 px de largura e a altura da janela. Uma camada escura cobre o resto. O X, o clique fora ou o ☰ de novo fecham. Ao lado do X, o alfinete fixa a lista: a camada some, o grid começa depois desses 220 px e a lista só sai se o alfinete for clicado de novo. Fixada, o teatro automático não entra. Sem live aberta, a faixa vertical "Cade a Live?" fica ao lado do grid, só na largura do texto. Com uma live aberta, essa faixa some.

No celular a tela é outra: vídeo na área, ☰ abre a lista pela esquerda e a engrenagem abre os ajustes em tela cheia. Não é o layout do PC deitado. Com uma live, ela ocupa a tela. Com duas ou mais, a faixa de baixo mostra Grid e o nome de cada uma, e rola para o lado se não couber. Grid mostra todas juntas: duas ficam uma sobre a outra; três ou mais seguem a grade de duas colunas. Tocar num nome volta aquela live para a tela cheia.

Em cada nome da lista, o apelido fica no centro. A linha do olho, da ampulheta e do infinito já ocupa o lugar dela o tempo todo, para o botão não mudar de tamanho. Sem ninguém assistindo, o nome fica no centro da caixa. Com alguém, o nome sobe para a linha dele e os ícones ficam na de baixo. Cada marca só aparece se o número for maior que zero.

Sem ninguém ao vivo, a área mostra uma figurinha triste, entre as 12 de `site/public/gifs/sad-1.webp` a `sad-12.webp`, quando os GIFs estão ligados. Com gente ao vivo e a grade vazia, mostra uma figurinha feliz, entre as 12 de `happy-1.webp` a `happy-12.webp`. Com os GIFs desligados, os dois casos mostram só o texto, centralizado nos dois eixos. São WebP animado, e o site lê a duração de cada quadro dentro do arquivo. Cada figurinha toca a animação 5 vezes e, na hora, entra a próxima da mesma lista. No fim, volta à primeira. As duas listas não se misturam. O navegador lembra em qual figurinha cada lista parou.

O modo teatro, na engrenagem ou na tecla T, esconde o topo na hora. Com uma live tocando e o mouse parado por 30 segundos, o teatro entra sozinho quando o padrão de teatro automático está ligado (padrão do admin ou preferência local). Com o menu de lives fixado, o automático não entra. A tecla T continua. No teatro manual, encostar no topo mostra a faixa. Esc sai do teatro. Quando entra uma live nova com a lista lateral oculta (modo teatro manual ou automático, tela cheia da grade ou tela cheia de um player), aparece um balão no canto superior esquerdo por 5 segundos, um por vez, sem encavalar. Enquanto ele está na tela, o mouse não abre a faixa de cima e não tira o teatro; as lives continuam. A lista de lives só abre no ☰. O mouse em cima do balão pausa a contagem, e ao sair ela continua de onde parou. Clicar no texto abre a live e dá play. O X fecha só o aviso e a interface volta ao normal. O volume de cada apelido fica no navegador. No quadro e na lista, o olho conta quem entrou com a senha, a ampulheta quem entrou pelo link temporário e o infinito quem entrou pelo link permanente. Em Ajustes dá para ocultar ou ativar os nomes no topo de cada quadro da grade. Picture-in-picture fica no controle do player.

Um apelido na lista coloca o quadro parado. O vídeo só baixa no play. Clicar de novo no apelido, ou no X do quadro, remove o player. O X não encerra a transmissão.

No PC, uma live ocupa a área. Duas lives ficam lado a lado enquanto a janela do navegador tem pelo menos metade da largura do monitor. Abaixo disso, ficam uma sobre a outra, para a imagem 16:9 usar a largura e sobrar menos tarja. Três ou mais continuam em duas colunas. No celular, duas lives no Grid ficam uma sobre a outra; três ou mais usam as duas colunas. Cada quadro mostra o apelido no topo, centralizado, o tempo todo, para distinguir lives do mesmo jogo. Clicar no quadro amplia. Clicar de novo, ou Esc, volta à grade. A grade e cada quadro têm tela cheia.

A reprodução começa muda. O volume vai de 0% a 200%, de 5 em 5 (acima de 100% amplifica via `GainNode` da Web Audio API). Mutar guarda o último nível. No navegador, o volume salvo por apelido fica limitado a no máximo 100%, e ao iniciar o play o volume nunca passa de 100% para proteger quem usa fone de ouvido.

**Ao vivo** pula para a ponta. Fica verde com atraso de até 7 segundos e vermelho acima disso. Quem está tocando e passa de 90 segundos atrás volta para a ponta. Uma pausa de 5 minutos ou mais também recomece na ponta.

Parar no programa, ou fechar a janela, avisa o servidor e o apelido sai na hora. Se a pessoa reabre a transmissão em até 1 minuto, quem já estava assistindo recebe o quadro de volta na grade com reprodução automática. Uma queda espera 90 segundos, com o quadro em "Offline. Aguardando a reconexão." Se a pessoa volta, o player reabre na ponta.

Os sons de entrada e de saída tocam depois do login. A entrada marca uma live que começou. A saída marca uma parada, ou uma queda que passou de 90 segundos. Cada um espera 3 minutos antes de repetir o mesmo apelido. O botão em Ajustes liga e desliga os dois. Ajustes também troca a senha da própria conta e baixa o programa `SpartanLive.exe`. No celular, o download só começa depois do Sim no aviso de que o arquivo é para Windows.

Antes da grade, quem tem conta não escolhe apelido: o login já é o nome, e esse nome aparece no topo, à esquerda da engrenagem (a conta admin aparece como `Admin`). O convidado que abre um link escolhe um apelido de 2 a 24 caracteres, que fica no `localStorage` daquele navegador e vira o crachá `Convidado - Temp - apelido` ou `Convidado - Perm - apelido`. Sem apelido o convidado não entra na grade nem conta como espectador.

Quem entra pelo link temporário vê o tempo restante no topo; quem entra pelo permanente vê a marca Permanente no mesmo lugar. Em Ajustes, quem está logado vê Espectadores e Gerar link. Espectadores abre as lives e, ao clicar numa, os nomes com o selo do caminho (👁 / ⏳ / ∞). O convidado não vê esse botão. Um toque em Gerar link abre ou fecha as opções de 3, 6, 12 ou 24 horas. Segurar o mesmo botão por 10 segundos cria o link permanente, como no PC. Com um temporário já no ar, o toque avisa “já tem temporário”; segurar com permanente já no ar avisa “já tem permanente”. Dá para ter um temporário e um permanente ao mesmo tempo. Copiar e Revogar só aparecem depois que o link existe. Copiar é verde com texto branco; Revogar é vermelho com texto branco. A marca Permanente e o relógio do temporário seguem o mesmo desenho do botão Espectadores. Revogar pede confirmação. O endereço copiado usa o site aberto na barra. Cada geração usa um código novo. Os dois links têm códigos diferentes; o servidor classifica o visitante pelo código no `guest.json`, não pelo que o cookie antigo dizia.

Quem entra por esse endereço assiste a grade, o volume e o teatro, e só vê as lives cujo dono marcou o tipo de convite no programa. Não vê o gerador, a lista de espectadores, o download do programa nem a troca de senha. Link vencido, revogado ou desconhecido abre uma tela cinza com os GIFs tristes. Quem já estava assistindo continua nessa tela, sem voltar ao login: o texto diz se o convite foi revogado ou se o tempo acabou. O cookie de sessão é um só por navegador (e as janelas anônimas do mesmo navegador compartilham esse cookie). Abrir o link temporário e o permanente na mesma sessão anônima faz o segundo atropelar o primeiro — para testar os dois ao mesmo tempo, use dois navegadores diferentes (por exemplo Chrome e Edge).

## Salas por URL

A sala principal é `/`. O admin cria as demais em **Ajustes → Pessoas → Salas**; nada é criado de fábrica (`rpg`, `spartan` etc. só existem se o admin criar). Ali ele marca os membros, edita o nome, arquiva e restaura. A principal não pode ser arquivada: na janela ela fica sempre no topo e mostra o botão **Arquivar desativado**, só para manter a coluna de ações igual às outras. A lista usa o cabeçalho **Sala/Ações** e todos os botões têm a mesma altura e alinhamento; o **Copiar link** guarda a URL. A janela de **Membros** segue o mesmo padrão, com as colunas **Conta/Acesso**, nome e papel à esquerda e checkbox à direita.

Ao entrar: **0 salas** mostra “sem acesso”; **1** entra direto; **2+** mostra o seletor. Dentro do app, a linha **Salas** em Ajustes troca de sala; a sala atual fica desativada. A principal, quando escolhida no seletor, usa `/?sala=principal`.

Cada sala tem um convite **temporário** (24h padrão; também 3/6/12h) e um **permanente**. O temporário vencido não volta: clique em **Gerar link** e escolha 24h (ou 3/6/12h); nada é criado ao abrir Ajustes ou esperar. O link continua `/v/<código>`, cai na sala dona e não serve para outra. O convidado só vê as lives cujo transmissor marcou o tipo de convite no programa.

No formulário de criar sala, **Nome da sala** é o título (pode ter espaço/acento) e **Endereço no link** é o final da URL (`spartanlive.example.com/rpg`): minúsculas, números, `_` e `-`, 2 a 32 caracteres. O formulário mostra o link final antes de criar.

O programa Windows aceita **só o domínio**: depois do login ele busca as salas ativas da conta e mostra o seletor (0/1/várias). A lista mostra **só o nome** da sala; o slug só aparece se duas salas tiverem exatamente o mesmo nome. O seletor abre a lista **abaixo** do campo, no mesmo padrão de Tela/Som/Qualidade, e o botão **↻** ao lado atualiza a lista sem fechar o programa. Se a sala escolhida deixou de estar liberada, o Transmitir avisa e não abre o `ffmpeg`; use o ↻ para atualizar. Também aceita `https://domínio/sala` para já pré-selecionar e validar. A live vai para `<sala>/<apelido>`; na principal, `<apelido>`. Uma live por instância; com a live no ar o seletor fica desativado.

No menu **Lives** de Ajustes (antes “Imagem”), **Reproduzir todas** abre na grade todas as lives ativas que a pessoa pode ver, **menos a própria live**, e dá play em todas; no celular entra no modo grade. Se a própria live já tiver sido adicionada manualmente ao grid, ela não é removida nem pausada pelo botão; se só houver a própria live, o aviso diz para adicioná-la manualmente. Quando alguém **para** a live, o quadro mostra “Live encerrada. Esta janela fecha em 10s.” e conta 10…1, fechando só aquela janela; queda de conexão de verdade continua com “Offline. Aguardando a reconexão.” por 90s.

A própria live aparece como **“Você”** no card e nas listas de lives; nas listas (rail do PC, lista mobile e “Lives” de Espectadores) ela fica sempre no topo, seguida por um separador e pelas outras em ordem alfabética. Na lista de espectadores, a conta que está assistindo à própria live aparece como **“Você (transmitindo)”**; nas outras, o próprio registro aparece como **“Você”** e os demais mantêm o apelido normal. A contagem continua incluindo você como espectador. O apelido real fica guardado em `title`/`aria-label` e não muda chaves de volume, miniatura ou HLS.

Cada card do grid tem um botão **Mover** (⋮⋮) no canto superior esquerdo, só visível quando há duas ou mais lives e fora de foco único/tela cheia. Segure e arraste: o card levanta e segue o ponteiro, o slot no grid troca ao cruzar o centro de outro card e os vizinhos fazem um ajuste curto; ao soltar, o card assenta no novo lugar. O vídeo não é clonado nem movido no DOM — só `order` CSS e `transform` —, então o HLS/áudio não param. A ordem fica no `localStorage` por sala (`spartan-live-grid-order-<slug>`), é local do navegador e não afeta outros usuários; lives novas entram no fim.

## RTMPS (transmitir de fora)

Como os amigos transmitem pela internet, use **RTMPS** na **1936**. A 443 continua aberta para eles assistirem; a 1935 fica só durante a transição do `.exe` antigo.

- `.env`: `RTMPS_HOST=spartanlive.example.com` e `RTMPS_PORT=1936`.
- O motor monta o volume `npm_letsencrypt` e usa `rtmpEncryption: optional` (ou `strict` depois), `rtmpsAddress: :1936` e `rtmpServerKey`/`rtmpServerCert` do certificado do NPM (o `npm-N` mostrado no painel; hoje `npm-3`).
- Libere **TCP 1936** no firewall e no port-forward do roteador. A 1935 fecha para a internet quando todos os transmissores estiverem no `.exe` novo.
- O `.exe` novo recebe o endereço RTMPS no login e usa um **token curto de publicação**; a senha não entra no comando do `ffmpeg`. O OBS usa a mesma porta **1936** com a chave de ingestão da conta.
- No PC da própria LAN, use `192.168.1.10` no campo Servidor: o site devolve RTMP local com token, então a 1935 pode ficar fechada para fora sem derrubar você. O domínio público é para quem transmite de fora (RTMPS).
- O `.exe` antigo continua na 1935/RTMP (modo legado) enquanto ela estiver aberta. Sem o `.exe` novo, não há RTMPS.
- O certificado do NPM renova sozinho; depois da renovação, reinicie o motor para ele ler a chave nova. Teste de fora com `openssl s_client -connect spartanlive.example.com:1936`.

### Se o `.exe` não abrir a live

- **Servidor** é só o host, IP ou domínio do site, por exemplo `192.168.1.10`; não
  coloque `:1935` nem `rtmp://` nesse campo. O endereço RTMP com token é montado pelo
  login. **Página** marcada; **Restreamer** vazio/desligado.
- Na LAN, a publicação usa `rtmp://IP:1935` automaticamente; de fora, RTMPS na 1936.
  A 1935 só precisa estar aberta para a rede local.
- “A tela mudou e a captura caiu” também aparece como texto genérico quando o `ffmpeg`
  recebe `error closing file`. Confira em `%APPDATA%\SpartanLive\spartan.log` se a linha
  anterior é `Server error: authentication failed`; nesse caso o problema é de conta,
  token ou sala, não de captura.
- Se a autenticação falhar logo após uma atualização do site, confirme que o
  `spartan-live-site` foi reconstruído e que o motor não está com configuração antiga.
  O hotfix de 13/12/2026 (`65e991c`) faz a chave OBS e o token curto do `.exe`
  conviverem, inclusive quando o MediaMTX repete o token em `password` e `token`.

## OBS Studio

O OBS pode publicar no mesmo motor do `.exe`, sem recodificação no servidor. Cada conta
com senha gera a própria chave em **Ajustes → Conta → OBS Studio**. O admin não precisa
entregar chave: ele controla quem publica ao criar a conta e liberar a sala. Redefinir a
senha de uma conta revoga a chave OBS dela.

O admin **não transmite** por OBS nem pelo `.exe`; a conta `spartan` é só de
administração e observação. No menu OBS dele aparece **Chaves OBS**, com a lista de
contas que têm chave, status (ativa, expirada ou permanente), datas e live ativa, além de
**Revogar** individual e **Revogar todas**. A lista atualiza enquanto o diálogo está
aberto e após cada ação; a chave secreta de outro usuário nunca é mostrada, só metadados.
Qualquer chave OBS antiga do admin deixa de autenticar e a API recusa gerar nova.

No **Linux** e no **macOS** não existe `SpartanLive.exe`; o caminho para transmitir é o
OBS Studio (instalado pela loja da distribuição, Flatpak ou site oficial). Ele captura
tela, janela e áudio pelo sistema — PipeWire/X11 no Linux — e publica no mesmo endereço
RTMPS/RTMP com a mesma chave. A página e as configurações de chave são as mesmas.

A chave é rotativa: gerar uma nova substitui a anterior e derruba a live que estava
usando a antiga. O dono pode clicar em **Visualizar** para ver a chave atual sem gerar
outra. A validade padrão é 7 dias, com atalhos de 3h a 1 ano, campo personalizado (horas,
dias, meses ou anos) e Permanente; ao expirar, novas publicações são recusadas e a live
ativa é encerrada. Chaves criadas antes do Visualizar continuam valendo como
permanentes, mas só podem ser mostradas depois de gerar uma nova.

O diálogo **Ajustes → Conta → OBS Studio** tem um bloco recolhível
**Como configurar o OBS** com o passo a passo, as configurações recomendadas e um link
discreto para esta seção no GitHub. O guia inline basta para configurar o OBS sem sair
do site.

O site acompanha as sessões OBS ativas com expiração em `obs-sessions.json` no volume
`spartan-viewer`. O arquivo guarda só caminho, apelido e `expAt` — nunca chave, token ou
senha —, tem limite de 512 entradas/64 KiB, é reescrito atomicamente com permissão
`600` e remove a entrada quando a live encerra, a chave é revogada/rotacionada ou expira.
Arquivo corrompido ou grande demais é ignorado e vira um único `.corrupt`; o site sobe
normal. Se o site reiniciar no meio de uma live, ele relê o arquivo e volta a derrubar a
sessão vencida; se o motor estiver fora, o arquivo é mantido até a próxima varredura.

Ao gerar a chave, o site mostra duas opções prontas com a mesma chave, para não precisar
editar URL:

1. **Servidor com token (recomendada):** Servidor =
   `rtmps://spartanlive.example.com:1936/sala/conta?token=CHAVE`; Chave de transmissão
   vazia.
2. **Chave separada (compatibilidade):** Servidor =
   `rtmps://spartanlive.example.com:1936/sala/conta?token=`; Chave de transmissão =
   `CHAVE`.

Na sala principal, o caminho é só `conta`; nas salas nomeadas é `sala/conta`. Em LAN,
as mesmas opções aparecem com `rtmp://192.168.1.10:1935/...`; use RTMPS para quem
transmite de fora. A chave só publica no nome da própria conta e nas salas que ela já
pode usar; não é a senha do site.

Configuração no OBS:

- **Configurações → Transmissão:** Serviço `Personalizado`; cole uma das duas opções
  acima. Se a versão do OBS recusar a chave vazia, use a opção 2.
- **Saída → Transmissão:** modo Avançado; encoder H.264 (NVENC/AMF/QSV ou `x264`);
  CBR; **keyframe 1 s** (no máximo 2 s); **B-frames 0**; preset de qualidade ou
  `veryfast`; sem multitrack/simulcast e sem HEVC/AV1.
- **Vídeo:** canvas 1920×1080 ou a resolução do monitor; saída 1080p ou 720p; 60 ou
  30 fps; NV12, Rec. 709, faixa Partial.
- **Áudio:** 48 kHz, estéreo, AAC 160 kbps, uma faixa (Track 1). Pode ser só o som do
  PC, só o microfone ou a mistura dos dois, decidida no OBS.
- **Rede:** cabo quando possível; upload de pelo menos 1,5× o bitrate; reconexão
  automática ligada.

| Qualidade | Resolução/FPS | Bitrate | Keyframe |
| --- | --- | ---: | ---: |
| Alta | 1080p 60 | 10 Mbps | 1 s |
| Alta | 1080p 30 | 6 Mbps | 1 s |
| Média | 720p 60 | 8 Mbps | 1 s |
| Média | 720p 30 | 5 Mbps | 1 s |
| Leve | 480p 30 | 1,5 Mbps | 1 s |

O OBS é dono das cenas, fontes, transições, overlays, filtros, mixagem, canais de áudio
e gravação local. O servidor só autentica, recebe, roteia e empacota em HLS; não
recodifica, não remixa as faixas e não corrige sincronia. Se uma fonte atrasar, o ajuste
é o **Sync Offset** do OBS.

Limitações do OBS nesta versão: não há miniatura automática, aviso de troca de qualidade
nem sinal de “Live encerrada” imediato ao parar; parar pelo OBS entra no fluxo de
reconexão de 90 s. O botão **Encerrar live** no site encerra na hora. Uma conta publica
uma live por vez; OBS e `.exe` ao mesmo tempo na mesma conta se derrubam.

A chave vale como senha de publicação: quem a tiver pode transmitir como aquela conta nas
salas permitidas e derrubar a live dela. Trate como senha, não mostre em prints e use
**Revogar chave** se vazar. O tráfego de fora é RTMPS; a 1935 sem criptografia fica só
na LAN.

Se o OBS não conectar:

- Confira se o Serviço é **Personalizado** e se a URL/base e a chave são exatamente uma
  das opções copiadas do site; não edite o `?token=` à mão.
- Fora da LAN, use `rtmps://...:1936`. RTMP na 1935 é só para a rede local ou transição.
- Teste de fora com `Test-NetConnection dominio -Port 1936`; o esperado é
  `TcpTestSucceeded : True`. Se falhar, veja firewall/port-forward/container.
- OBS exige certificado de CA pública; certificado autoassinado ou acesso por IP não
  funciona no RTMPS. Na LAN, use a opção RTMP.
- Use H.264 + AAC, uma faixa de áudio e desligue multitrack/simulcast. HEVC/AV1 podem
  não tocar no navegador.
- Se a chave foi revogada ou a senha redefinida, gere uma nova em
  **Ajustes → Conta → OBS Studio**.

## Preferências e padrão do admin

O admin define em **Ajustes → Pessoas → Padrões do site** cinco padrões: mostrar nomes no
grid, sons de entrada/saída, GIFs decorativos, modo teatro automático e contagem de
espectadores no grid. Isso vale para quem ainda não personalizou e para contas/visitantes
novos; quem já mexeu no navegador mantém a própria escolha. Os padrões ficam em
`settings.json`, no volume `spartan-viewer`.

Cada pessoa pode mudar essas cinco opções no próprio navegador. **Usar padrão do admin**
apaga só essas escolhas locais e volta a seguir o servidor; não apaga conta, volume por
amigo, modo PC/celular, apelido, lista fixada nem índice dos GIFs. O admin ainda tem
**Restaurar de fábrica** para voltar os cinco padrões para “ligado”.

Os títulos das categorias em Ajustes (Lives, Convites, Salas, Preferências, Pessoas e Conta) ficam centralizados em maiúsculas entre linhas vermelhas. As confirmações de ações destrutivas usam um modal do próprio site, com Cancelar/Confirmar, Esc e clique no fundo cancelando; não há mais `window.confirm` do navegador.

Os GIFs (tela vazia, feliz/triste, roleta e tela de convite encerrado) usam o tamanho
natural do arquivo, limitado ao espaço disponível acima do texto: só reduzem
proporcionalmente quando são maiores que o grid, sem empurrar o texto nem criar rolagem.
O botão **GIFs** vale para todos eles: desligado, nenhum GIF decorativo aparece nem anima
(inclusive o da tela de convite encerrado), e o texto fica centralizado; religar retoma
o carrossel. Os ícones de
espectadores no grid são clicáveis para conta com senha e abrem a lista já naquela live,
sem acionar o player; convidado não acessa a lista. Todos os botões de copiar mostram
“Copiado!” por alguns segundos, ou “Não copiou” quando a área de transferência falha.

## Chat temporário

O botão **Chat** fica fixo no rodapé do menu esquerdo (e no drawer do modo celular) e abre o chat **da sala atual** em um modal 500×500 centralizado sobre o grid. Só quem tem acesso àquela sala participa: conta com senha, convidado temporário ou convidado permanente vinculado à sala; outra sala não vê nem recebe as mensagens. O botão mostra uma bolinha vermelha quando há mensagem nova que aquele navegador ainda não leu (estado em `localStorage` por sala+identidade, marcado como lido ao abrir o modal e ao receber mensagens com o modal aberto). No cabeçalho do chat há três botões: **notificações** (liga/desliga os avisos por 12h), **?** (modal “Sobre o chat” com o resumo de tempos, limites e formatos) e **✕**. Fechar com Esc, ✕ ou clique fora funciona em camadas: com uma imagem ou o “Sobre” aberto, o primeiro Esc fecha só a camada de cima.

- **Datas:** a mensagem mostra só `HH:mm` se for do dia local atual; mensagens de dias anteriores mostram `dd/mm/aaaa - HH:mm`. Ao virar o dia com o chat aberto, os horários são recalculados.
- **Avisos de mensagem:** com o chat fechado, mensagem nova de outra pessoa mostra um aviso **10s** no canto superior esquerdo, em uma faixa própria abaixo do aviso de live (os dois nunca se sobrepõem nem se empurram). O aviso só se repete **15s** depois do início da exibição; mensagens dentro desse intervalo são ignoradas, sem fila nem avisos atrasados. Não notifica na primeira carga, em mensagem própria nem com o chat aberto. O botão de notificações do chat pausa os avisos por **12h** (expiração em `localStorage`); depois volta sozinho, e reativar antes não recupera mensagens antigas.

- **Expiração:** cada mensagem e cada imagem tem o próprio TTL de **6 horas** (`CHAT_TTL_HOURS`, configurável). Uma mensagem antiga some sozinha ao completar 6h sem apagar as mensagens novas; não existe mais “chat do dia” nem limpeza à meia-noite. O modal não avisa quando uma mensagem expira: ela simplesmente sai da lista no próximo poll/segundo. Não há persistência: texto e imagens ficam só na memória/arquivo temporário do container, nunca em `users.json`, volume, git ou Restic; reiniciar o container limpa o chat.
- **Mensagens:** caixa com placeholder “Escreva uma mensagem...” e texto de até **5.000 caracteres**, ordem por id/horário do servidor. Enter envia e Shift+Enter quebra linha (respeita composição de acentos/IME). Scroll inteligente: só desce automaticamente se a pessoa estiver perto do fim. Esc/clique fora/X fecham; o campo recebe foco ao abrir; em telas pequenas o modal se ajusta ao viewport.
- **Texto formatado com segurança:** a caixa é simples, sem seletor de emoji e sem botões de negrito/itálico, mas aceita Markdown e HTML colado. O servidor guarda o texto como Markdown/plain; o cliente renderiza com **marked 18.4.5 + DOMPurify 3.5.3** (vendorizados em `site/public/vendor/`, hashes registrados abaixo), sem executar HTML cru/script, sem imagens externas, links apenas `http`/`https`/`mailto` com `rel=noopener noreferrer`; emojis Unicode são preservados. HTML rico colado do clipboard é convertido para Markdown com **Turndown 7.2.5 + plugin GFM 1.0.2** no paste. Se `marked`/DOMPurify faltarem, cai para texto escapado.
- **Imagens:** botão **Anexar** (file picker) ou Ctrl+V com imagem no clipboard; até **3 imagens por mensagem**, **15 MB por imagem**, apenas JPEG/PNG/WebP/GIF (validação por magic bytes; SVG e outros são recusados com 415). O anexo aparece como miniatura ~50px com botão de remover antes de enviar; depois de enviada, clique abre no visualizador compartilhado e há botão **Baixar** (endpoint autenticado pela sala, `Cache-Control: no-store`). Upload e mensagem são endpoints separados (`/api/chat/upload` binário e `/api/chat` JSON): o upload nasce pendente por 15 min, só é anexado pelo mesmo dono/sala e é apagado se expirar sem uso. Imagens ficam em diretório temporário do container, fora do volume; ao expirar a mensagem, o arquivo é removido.
- **Limites/abuso:** `CHAT_MAX_MESSAGES=1000` e `CHAT_MAX_ROOM_MB=300` por sala, token buckets para envio/upload/poll (`CHAT_SEND_BURST`, `CHAT_SEND_RATE_PER_SECOND`, `CHAT_UPLOAD_*`, `CHAT_POLL_*`), POST sujeito a Origin/CSRF e todos os limites já existentes. `readJson` continua com 2 KB nas rotas normais, mas o POST do chat usa 32 KB (texto+ids).
- **Admin e moderador:** **Ajustes → Pessoas → Limpar chats** (com modal de confirmação) chama `POST /api/admin/chat/clear`. O admin apaga imediatamente texto e imagens de todas as salas; o moderador apaga só as salas a que tem acesso. O epoch do chat muda para os clientes abertos resetarem a lista.
- **Arquivos vendorizados:** `marked.js` `f87bccdf9b1d7003932eccc61bf8c1057ffa480122c341ef2daaa6c8c2bc21b3`, `purify.min.js` `67e92273428249a5085fb71928eb3f15f05953acb6c711d40ae7df8fa985f09f`, `turndown.js` `f46330e27d6009ecc3b001237e735cf58293772d2a465436a61de6f536b59a81`, `turndown-plugin-gfm.js` `cf744cc1b7580f06d64ce236a4ff2630a53d389eccf2133a09d71ca443511912` (atualização manual, como hls.js/FFmpeg).

A mesma interface mostra o ícone `spartan-taskbar.png` no cabeçalho e nas telas de login; clicar nele abre o **visualizador compartilhado de imagens**, o mesmo dos anexos do chat. O palco ocupa quase toda a janela (`94vw × 88dvh`, proporcional em 1366×768, Full HD e 4K), sem cortar cantos: imagens pequenas ficam no tamanho natural e maiores são reduzidas para caber. A roda do mouse para cima aumenta e para baixo diminui o zoom (1x a 5x, relativo ao ajuste), arrastar move a imagem ampliada e o botão **100%** aparece quando há zoom para voltar ao ajuste inicial. Fecha com X, clique fora ou Esc; aberto pelo chat, o primeiro Esc fecha só a imagem e o segundo fecha o chat.

## Contas

Cada pessoa tem a própria conta em `users.json`, no volume `spartan-viewer`, com papel de admin ou de usuário. Na instalação nova, o admin é o `VIEWER_USER` (por padrão `spartan`), com senha sorteada e troca obrigatória no primeiro login. Qualquer conta com senha assiste a grade. **Pessoas → Contas de acesso** abre para o admin e para contas com o cargo adicional de **moderador**. Para dar acesso a uma sala, use **Pessoas → Salas → Membros**; a conta pode estar em várias salas e cai em “sem acesso” se não estiver em nenhuma.

O **admin** vê em cada conta comum o botão **Moderador** (cinza desligado, verde ligado, somente admin altera; conta admin não recebe o cargo) ao lado de **Nova senha** e **Excluir**. Um moderador pode listar contas, gerar **Nova senha** apenas de contas comuns (nunca de admin ou de outro moderador) e **Limpar chats** das salas a que tem acesso; não cria nem exclui contas, não altera salas/padrões/chaves OBS e não define moderadores. O cargo é lido do `users.json` a cada requisição, então removê-lo tira os poderes na hora; cada ação de staff fica registrada no log do servidor (quem, alvo, ação e horário, sem senha/token). O botão de redefinir senha aparece como **Nova senha** (não “Novo link”) e gera o mesmo link de primeiro acesso de 24h, derrubando sessões e transmissões da conta.

O admin cria a conta com o mesmo nome que a pessoa vai usar no programa: minúsculo, 2 a 24 caracteres, letras, números, `_` e `-`. A conta nasce **sem senha** e não entra no site nem publica até usar o link. O botão **Copiar link** pega o endereço `/p/...`, que vale 24 horas e serve uma vez só: a página pede a senha nova (mínimo 12 caracteres, diferente do nome da conta e fora da lista de senhas óbvias) e já entra logada.

Ao lado dele, **Copiar mensagem** copia esse mesmo link dentro de um texto pronto para WhatsApp: na conta nova, explica o que é o site, o login, o prazo do link e que quem também for transmitir baixa o `SpartanLive.exe` dentro do site; no link novo de quem perdeu a senha, avisa que a senha antiga parou de valer e que as sessões abertas caíram. Quem só assiste continua entrando por link de convite (`/v/...`), que não abre transmissão.

Pelo terminal, `./admin-reset.sh link ana` e `./admin-reset.sh add beto` imprimem a mesma ideia em duas linhas. Com `SITE_URL=https://spartanlive.example.com` no `.env`, o link sai completo e pronto para colar; sem essa variável, o script mostra o caminho `/p/...` e lembra de preencher o endereço.

Na mesma lista o admin redefine a senha — o link novo derruba as sessões abertas daquela conta, e o programa dela só volta a publicar digitando a senha nova —, exclui a conta e liga/desliga o cargo de moderador; criação/exclusão/papéis de admin continuam só do admin. O último admin não sai, e ninguém exclui a própria conta. Sem `users.json` válido, o servidor guarda o arquivo quebrado de lado e cria a lista de novo.

Quem transmite digita no programa o apelido (a conta) e a senha da conta. Quem usa o OBS gera a chave de ingestão em **Ajustes → Conta → OBS Studio** e publica com ela, sem usar a senha no OBS. O site só libera a publicação no caminho igual ao nome da conta, então ninguém publica no lugar de outra pessoa. Conta ainda sem senha não publica.

Na atualização de um servidor antigo, o `password.json` vira a senha da primeira conta. A credencial única dos programas antigos foi revogada: só publica quem digitar a conta e a senha dela. Ordem do deploy: site, motor e depois o `.exe` novo com a conta de cada um.

## Segurança

A senha de cada conta é scrypt, com sal próprio, em `users.json`; nas rotas HTTP o cálculo roda de forma assíncrona e conta inexistente paga o mesmo custo, para não congelar o event loop nem vazar nomes por tempo. O cookie de sessão é HttpOnly e carrega o carimbo da senha: trocar ou redefinir a senha derruba as sessões antigas daquela conta. Em HTTPS ele também é Secure.

A política de senha nova exige **12 a 128 caracteres**, recusa senhas da lista de padrões óbvios e recusa senha igual ou que contenha o nome da conta (quando o nome tem 4+ caracteres); não exige símbolo/maiúscula. Ela vale apenas ao definir/trocar/redefinir a senha: contas existentes com senhas curtas continuam entrando com o hash salvo até trocarem a própria senha; não há reset geral.

POSTs de API com `Origin` de outro site recebem 403; se não houver `Origin` (`.exe`, OBS, curl) a requisição segue. `/api/mtx-auth` é isento porque o motor fala direto com o site por dentro do Docker. A pasta `/app/data` é ajustada para `0700` (best effort) e os arquivos sensíveis continuam `0600`.

O rate limit é separado por finalidade e **nunca usa o IP do container do motor/site como chave**: login tem 8 falhas/5 min por IP e 20 falhas/15 min por conta; as rotas do publicador têm 8 falhas/5 min por IP; `/api/mtx-auth` só conta falhas de `publish` por `body.ip` (20/min) e nunca bloqueia `read`/`api` do MediaMTX; o HLS tem token bucket configurável por sessão/IP (`HLS_RATE_PER_SECOND`, `HLS_BURST`, `HLS_IP_RATE_PER_SECOND`, `HLS_IP_BURST`, `HLS_MAX_CONCURRENT`). Requisições públicas/convites e HLS sem sessão têm bucket de abuso próprio. Todos os 429 enviam `Retry-After`.

`TRUSTED_PROXIES` aceita IPv4 e IPv6/CIDR separados por vírgula. O gateway do Docker e o loopback já são confiáveis; se o NPM estiver em outro host, liste o IP dele, e se o domínio do site passar pela Cloudflare, liste também os ranges oficiais IPv4 e IPv6 da Cloudflare. Sem isso, todos os visitantes atrás do proxy viram o mesmo IP e um bloqueio pode atingir gente inocente.

A chave OBS é sorteada com 32 bytes, fica em `users.json` como hash SHA-256 para
autenticar e também criptografada para o dono poder usar **Visualizar**. Ela não é a
senha da conta, só autoriza publicar no caminho da própria conta e nas salas liberadas,
tem validade configurável (padrão 7 dias, até 1 ano ou permanente) e o reset de senha do
admin revoga a chave. Publicar com OBS exige a mesma proteção de RTMPS da 1936; a 1935
fica para a LAN.

Para transmitir de fora, use RTMPS. O `.exe` novo recebe do login um token curto de publicação e o comando do `ffmpeg` não carrega a senha. O `.exe` antigo usa senha só no modo legado (RTMP 1935). O login e os avisos nunca caem para HTTP em domínio público. O `.env` fica `600`. A API do NPM entrega a chave privada de certificados customizados para qualquer admin: apague contas temporárias e não guarde chaves em arquivo/chat.

`X-Forwarded-For` só é aceito quando o pedido chega de um proxy local. Acesso direto na 8097 não escolhe o próprio IP.

O HLS e a lista exigem sessão de uma conta com senha. Publicar, parar, trocar de tela, enviar a miniatura e o compartilhamento com convidados exigem a conta de quem transmite, e o caminho publicado tem que ser `<sala>/<conta>` (ou `<conta>` na principal). A publicação por OBS usa a chave de ingestão da conta, conferida em `/api/mtx-auth`; ela não substitui a sessão de quem assiste. A credencial única antiga (`PUBLISH_USER` / `PUBLISH_PASSWORD`) não existe mais. O `.exe` novo usa um token curto de publicação (a senha não vai no `ffmpeg`); o `.exe` antigo com conta ainda publica por RTMP 1935 enquanto essa porta estiver aberta. O nome da live só aceita o mesmo conjunto do apelido. O visitante do link usa o mesmo cookie, com o prazo do convite ou longo no permanente, e não troca a senha, não vê aviso de versão nem baixa o programa (o servidor responde 401/403 para convidados em `/download/SpartanLive.exe`, `/api/version/notice` e `/api/version/ack`). Os convites ficam em `guest.json`, no volume `spartan-viewer`, por sala, com temporário e permanente separados. Em cada pedido o servidor confere o código do cookie contra esse arquivo (acesso 2 ou 3) e aplica a caixa correspondente do programa. A limpeza das miniaturas usa todas as lives ativas, não só as que o convidado pode ver, para um visitante sem permissão não apagar a foto dos outros.

Ficam fora do git: `.env`, `motor/mediamtx.yml`, `publisher/publish.json`, `publisher/dist/`, `publisher/ffmpeg/`, `publisher/build/`, `download/`, `backups/`, `.vscode/` e o `NOTAS-futuro.md` (anotações locais, quando existir).

Para backup dos dados do volume (contas, salas, convites, OBS e configurações), rode `./scripts/backup-data.sh [pasta-de-destino]`; o arquivo sai com permissão `600`. Para restaurar, pare o site, extraia o `.tar.gz` e copie o conteúdo de `data/` para o volume `spartan-live_spartan-viewer`, depois suba o site de novo. Guarde cópias fora do servidor.

## Testes

```sh
cd publisher
python -m unittest test_spartan_live.py
```

```sh
cd site
node --test
```

Os testes do site sobem um servidor de verdade numa porta livre, com `users.json` e `guest.json` numa pasta temporária, e não tocam no volume do Docker. A suíte do OBS cobre geração/revogação da chave, as duas opções de URL, o caminho da conta, a sala permitida e o compartilhamento. Hoje são **159 testes do site** e **68 do programa**.

Os testes do programa trocam o `log_path` para uma pasta temporária, apagada no fim: o `spartan.log` de `%APPDATA%\SpartanLive` fica intocado, sem as recusas 401/429/500 e os avisos de captura parada que a suíte provoca de propósito.
