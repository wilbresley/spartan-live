# Spartan Live — regras para agentes

## Build e entrega do programa Windows

- Antes de gerar o `.exe`, rodar as suítes:
  - `cd site; node --test`
  - `cd publisher; python -m unittest test_spartan_live.py`
- Gerar com `publisher\build.ps1`. Ele gera `publisher\dist\SpartanLive.exe`,
  tenta copiar para `C:\POGRAMAS\SpartanLive.exe` e, se o arquivo estiver
  travado porque o programa está aberto, encerra **somente** o processo
  `SpartanLive` e repete a cópia.
- Nunca encerrar outros processos. Se a cópia continuar falhando, parar e
  avisar; não apagar nem renomear o arquivo do usuário.
- Depois do build, enviar o mesmo `SpartanLive.exe` para
  `download/SpartanLive.exe` no servidor de produção.
- Se houver mudança de site no mesmo trabalho, reconstruir o container do site.
  Não reiniciar o motor só por causa do `.exe`.

## Versão e releases

- A versão oficial do programa/site fica em **`site/VERSION`** (semver, hoje `1.0.0`). O site lê esse arquivo (`GET /api/version`) e o build do `.exe` embute o mesmo valor; não duplique número de versão em outro lugar.
- **Não mude `VERSION` a cada edição, build ou teste.** Trabalho normal mantém a versão atual.
- A versão só muda quando o usuário pedir um **commit/push de release** ou confirmar que é para lançar.
- Se o pedido de commit/push não deixar claro se é release ou apenas um checkpoint, **pergunte antes**: “é para atualizar a versão agora ou aguardar mais mudanças?”. Se for checkpoint/WIP, faça commit/push **sem** bump.
- Em release: escolha o incremento (correção = patch `1.0.1`, recurso novo = minor `1.1.0`, quebra = major `2.0.0`), atualize `site/VERSION`, `CHANGELOG.md` e docs, rode `cd site; node --test` e `cd publisher; python -m unittest test_spartan_live.py`, **regenere o site e o `.exe` com a mesma versão**, publique `download/SpartanLive.exe` e atualize a produção. Site e `.exe` nunca podem ficar com versões diferentes; se só o site mudou, o `.exe` ainda é regerado com a mesma versão no release para não disparar aviso de atualização à toa.
- Documentação-only sem pedido de release não precisa bumpar versão.

## Salas e convites

- O convite temporário é sempre manual: só nasce no **Gerar link**; nunca ao
  abrir Ajustes, no polling ou no boot.
- A sala principal é `/` e não pode ser arquivada.
- Duas lives/duas capturas independentes na mesma conta estão descartadas.
