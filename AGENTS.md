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

## Salas e convites

- O convite temporário é sempre manual: só nasce no **Gerar link**; nunca ao
  abrir Ajustes, no polling ou no boot.
- A sala principal é `/` e não pode ser arquivada.
- Duas lives/duas capturas independentes na mesma conta estão descartadas.
