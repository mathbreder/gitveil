# GitVeil

Extensão para o VS Code que permite manter alterações locais de um repositório Git **fora do fluxo normal de versionamento**, usando três mecanismos nativos do Git:

| Mecanismo | Comando Git equivalente | Para que serve |
|---|---|---|
| **Exclude** | entradas em `.git/info/exclude` | Ignorar arquivos **não rastreados** (ou padrões) apenas nesta máquina. |
| **Skip Worktree** | `git update-index --skip-worktree` | Fazer o Git ignorar alterações locais de um arquivo **rastreado**. |
| **Assume Unchanged** | `git update-index --assume-unchanged` | Usado apenas em flags criadas antes, para compatibilidade. Não é mais oferecido para novos arquivos (não é proteção confiável, veja abaixo). |

A extensão mostra tudo em uma única view, **Arquivos ocultos**, na Activity Bar. permite ativar/suspender os filtros sem perder a configuração e oferece **Pull**, **Checkout** e **Trocar de branch protegidos**, que preservam alterações locais antes de a operação do Git rodar.

---

## Sumário

1. [Requisitos](#requisitos)
2. [Desenvolvimento](#desenvolvimento)
3. [Uso](#uso)
4. [Os três mecanismos](#os-três-mecanismos)
5. [Operações protegidas](#operações-protegidas)
6. [Configurações](#configurações)
7. [Garantias de segurança](#garantias-de-segurança)
8. [Limitações reais das APIs](#limitações-reais-das-apis)
9. [Arquitetura](#arquitetura)
10. [Persistência](#persistência)
11. [Internacionalização](#internacionalização)
12. [Testes e qualidade](#testes-e-qualidade)
13. [Empacotamento (.vsix) e CI](#empacotamento-vsix-e-ci)
14. [O que não foi implementado](#o-que-não-foi-implementado)

---

## Requisitos

- **VS Code** 1.95 ou superior.
- **Git** com suporte a `stash push --pathspec-from-file` (testado com Git 2.56). Versões mais antigas podem não ter essa opção; nesse caso as operações protegidas com stash falham com a mensagem do Git, sem alterar arquivos.
- **Node.js** 22 (apenas para desenvolvimento).
- **pnpm** 10.28 (gerenciador de pacotes oficial do projeto).
- Workspace **confiável** (`untrustedWorkspaces` não é suportado, porque a extensão executa o Git e altera flags do índice).

## Desenvolvimento

```bash
pnpm install --frozen-lockfile --engine-strict
pnpm run build          # compila src/ para out/
```

Para testar no VS Code: abra a pasta do projeto, rode `pnpm run build` e pressione **F5** (configuração *Run Extension*). Se preferir o VS Code para o fluxo de debug, crie um `launch.json` apontando para a pasta do projeto.

### Scripts

| Script | O que faz |
|---|---|
| `pnpm run lint` | ESLint com `@mathbreder/eslint-config` (flat config, `eslint.config.mjs`). |
| `pnpm run lint:fix` | Aplica as correções automáticas permitidas pelo ESLint. |
| `pnpm run typecheck` | `tsc --noEmit` com `strict` e as opções extras de segurança de tipos. |
| `pnpm run test` | Testes com Vitest (unitários, de integração com Git real e de i18n). |
| `pnpm run test:coverage` | Testes com relatório de cobertura (`coverage/`). |
| `pnpm run build` | Compilação para `out/`. |
| `pnpm run check` | `lint` + `typecheck` + `test` + `build`. É o gate exigido antes de qualquer entrega. |
| `pnpm run l10n:extract` | Extrai as mensagens `vscode.l10n.t(...)` para `l10n/bundle.l10n.json`. |
| `pnpm run package` | Compila e gera `gitveil.vsix`. |

## Uso

### Sidebar

O ícone **GitVeil** abre o container com uma única view, **Arquivos ocultos**. Ela lista os repositórios e os arquivos ocultos em cada um. Você não escolhe o mecanismo: o **Ocultar arquivo** decide como ocultar (veja [Como o GitVeil escolhe](#como-o-gitveil-escolhe)). Cada item mostra um ícone, o mecanismo usado e uma descrição de estado:

| Estado | Significado |
|---|---|
| Ativo (olho fechado, verde) | Configurado e aplicado no Git. |
| Suspenso (pausa, cinza) | Configurado, mas temporariamente não aplicado. A configuração foi mantida. |
| Divergente (alerta, amarelo) | O estado real no Git não corresponde à configuração (por exemplo, a flag foi mudada no terminal). Atualize ou reative. |
| Inexistente (arquivo X, vermelho) | O arquivo não existe no disco. |
| Não rastreado (interrogação, vermelho) | Skip Worktree/Assume Unchanged exigem arquivo rastreado. |
| Erro (vermelho) | A última tentativa de aplicação falhou. O motivo aparece no tooltip. |
| Externo (tomada, roxo) | Flag ou linha de exclude criada fora do GitVeil. É apenas informativo e nunca é removido pela extensão. |

Quando um arquivo gerenciado tem alteração local que o Git não consegue levar para outra branch, a view mostra um aviso sob o repositório: *Switching to X would be blocked by local changes in: Y*. O aviso é calculado a partir do estado do Git e não intercepta nada. Ele é atualizado ao focar a janela, ao mudar `.git/index` ou `.git/info/exclude` (o que inclui a maioria das trocas de branch) e ao clicar em **Atualizar**. Uma edição de conteúdo sem mudança no index só aparece após uma dessas ações.

Com o GitLens instalado, cada branch local listada na view do GitLens tem o botão **Trocar branch pelo GitVeil**, que executa a troca protegida sem abrir outro seletor. Essa integração lê a estrutura interna dos itens do GitLens, que não é uma API pública: se o GitLens mudar, o botão mostra um erro em vez de agir. Branches remotas não são suportadas.

Quando uma troca de branch feita pelo Git embutido do VS Code (SCM ou paleta de comandos) falha e há bloqueios conhecidos, a GitVeil mostra uma notificação com o botão **Trocar pelo GitVeil**, que executa a troca protegida. A detecção é por inferência: o VS Code não informa o erro nem a branch de destino, então a GitVeil compara o HEAD antes e depois do checkout. Há falsos positivos, como `git checkout -- arquivo` ou um checkout para a própria branch, e falsos negativos depois de uma troca feita fora do VS Code, até o próximo checkout. Trocas pelo terminal não são detectadas.

Na barra da view: **Atualizar**, **Ocultar arquivo**, **Adicionar padrão de exclusão**, **Revelar todos os arquivos**. Nos repositórios: ativar/suspender todos os filtros, Pull protegido, Checkout protegido, Trocar branch protegido e recuperar operação interrompida. Nos itens: ativar/suspender, abrir arquivo, mostrar no Explorer, **Revelar arquivo** e ver status.

### Menus de contexto

Clique com o botão direito em um arquivo ou pasta no **Explorer**, na **aba do editor**, no **editor de texto** ou em um arquivo do **Source Control**, e use o submenu **Git Local Filters**:

- Hide File (Ocultar arquivo)
- Reveal File (Revelar arquivo)
- Show Filter Status

A seleção múltipla é suportada. O repositório dono de cada arquivo é identificado automaticamente, inclusive em workspaces com várias pastas e repositórios aninhados.

### Adicionar pela extensão

O botão **Ocultar arquivo** permite escolher arquivos ou pastas pelo seletor visual, ou digitar um caminho relativo com validação em tempo real. Você não precisa escolher o mecanismo: a GitVeil o decide sozinha (veja abaixo). Padrões glob são cadastrados pelo botão **Adicionar padrão de exclusão**.

### Como o GitVeil escolhe

| Situação do arquivo | O que acontece |
|---|---|
| Não rastreado | Exclude (`.git/info/exclude`). |
| Rastreado, sem alteração staged | Skip Worktree. Funciona com ou sem alteração no conteúdo. |
| Rastreado, com alteração staged | Pede confirmação para remover do stage e, só então, aplica Skip Worktree. O conteúdo não muda. |
| Já ignorado pelo `.gitignore` | Informa que já está ignorado e não faz nada. |
| Em conflito de merge | Recusa, até o conflito ser resolvido. |
| Pasta | Exclude. Pastas só são aceitas assim, e padrões glob usam o botão próprio. |

Assume Unchanged não entra nessa escolha. Ele ainda é lido e removido para filtros criados antes, mas não é oferecido para novos arquivos.

**Revelar arquivo** e **Revelar todos os arquivos** removem apenas a regra ou a flag que a GitVeil criou. Nenhum conteúdo de arquivo é alterado.

Se o repositório estiver **ativo**, o filtro é aplicado imediatamente. Se estiver **suspenso**, o item apenas fica registrado para a próxima ativação.

## Os três mecanismos

### Exclude (`.git/info/exclude`)

- Escreve um **bloco gerenciado** delimitado por marcadores; linhas e comentários externos são preservados byte a byte.
- Caminhos são ancorados à raiz do repositório e caracteres especiais do gitignore são escapados.
- **Não altera `.gitignore`** e **não adiciona nada ao índice**.
- **Atenção:** Exclude **não ignora alterações em arquivos já versionados**. Para isso use Skip Worktree.
- O `info/exclude` é compartilhado entre worktrees do mesmo repositório (comportamento do Git). Por isso o bloco é a união dos filtros de todas as worktrees registradas.

### Skip Worktree (`git update-index --skip-worktree`)

- Aplicado somente a **arquivos rastreados**. A extensão valida isso antes de aplicar.
- O estado real é lido de `git ls-files -v -z` (letra `S`/`s`), não do `git status`.
- Use para configurações locais versionadas que você não quer commitar.

### Assume Unchanged (`git update-index --assume-unchanged`) — somente legado

- Não é mais escolhido automaticamente. Filtros criados antes continuam sendo lidos e removidos normalmente.
- Aplicado somente a arquivos rastreados (letra `h`/`s` no `ls-files -v`).
- **É uma dica de otimização para o Git, não uma proteção confiável.** Se o arquivo for modificado pelo Pull ou Checkout, o Git pode sobrescrevê-lo sem avisar. Prefira Skip Worktree para proteger alterações locais.
- Skip Worktree e Assume Unchanged **não são intercambiáveis**; cada um tem flag, leitura e remoção próprias.

### Propriedade das flags

A extensão só remove flags que **ela mesma criou** (`ownsRestriction`). Se uma flag já estava ativa antes do cadastro, ela é considerada externa: é mostrada como **Externo** e não é removida ao excluir o item.

## Operações protegidas

**Pull protegido**, **Checkout protegido** e **Trocar branch protegido** estão na Command Palette (`GitVeil: …`), na view e nos menus da própria extensão. Antes de executar, a extensão verifica:

1. Se já existe operação interrompida (journal pendente) → bloqueia.
2. Se há merge, rebase, cherry-pick ou revert em andamento → bloqueia.
3. Se há conflitos não resolvidos → bloqueia.
4. Alterações relevantes nos arquivos cadastrados: alterações ocultas por flag (detectadas comparando o conteúdo do disco com o blob do índice, **independente das flags**), unstaged, staged, excluídos localmente, não rastreados, ignorados e com alterações não salvas no editor.
5. Alterações staged de qualquer arquivo (inclusive não cadastrados).

Se não houver nada relevante, a operação roda direto. Caso contrário, aparece o diálogo **"Existem arquivos protegidos com alterações locais. Como deseja continuar?"**:

Quando a operação protegida encontra alterações locais em arquivos gerenciados, a extensão usa stash automaticamente, sem perguntar:
   - Grava um journal (`.git/gitveil-transaction.json`) antes de qualquer mudança.
   - Libera **somente** as flags dos arquivos que têm alterações, guardando exatamente quais eram.
   - Cria um stash **restrito aos arquivos cadastrados** com `--pathspec-from-file` e NUL. O stash é identificado pelo marcador único da transação, nunca por `stash@{0}`.
   - Arquivos não rastreados e ignorados não entram no stash (ele não os inclui); são copiados para `.git/gitveil/backups/<transação>/` e verificados por tamanho.
   - Executa a operação e reaplica o stash. Usa `stash apply --index` somente quando há alterações staged, para preservá-las; caso contrário, aplica sem `--index`. Só então remove o stash.
   - Restaura as flags exatamente como estavam.

Nunca usa `reset --hard`, `checkout --force` ou `clean` para proteger suas alterações.

### Falhas e recuperação

- **Falha da operação do Git:** a extensão reaplica o stash e restaura as flags. A falha é apresentada com o motivo do Git.
- **Conflito de conteúdo em arquivo gerenciado:** a versão local prevalece e o arquivo continua oculto. A versão oficial do branch de destino fica no índice e no HEAD, sem marcadores de conflito e sem nada adicionado ao stage. Uma notificação informativa, sem bloquear a operação, lista os arquivos afetados. Nenhuma ação é necessária.
- **Conflito que exige intervenção** (arquivo não gerenciado, arquivo com alteração staged, ou conflito estrutural, como arquivo que virou pasta): o stash é **mantido** e a extensão mostra uma notificação com duas ações:
  - **Resolver conflitos:** abre os arquivos em conflito. Depois de resolver e fazer `git add`, clique em **Concluir restauração**: o stash é removido assim que as alterações estiverem aplicadas.
  - **Reverter aplicação do stash:** restaura somente os arquivos em conflito para a versão oficial (HEAD), sem tocar em outros arquivos nem na branch. Um arquivo que você editou depois do conflito não é revertido e é listado para resolução manual. Stash, flags e operação pendente são mantidos. Para reaplicar sua versão local, use **Recuperar conteúdo local**. Não use `git stash apply` manualmente: com arquivos protegidos, o Git renomeia o arquivo para `<nome>.stash.<id>` e remove a flag.
- **Interrupção do VS Code:** ao ativar, a extensão detecta o journal e oferece **Recuperar**. A recuperação reaplica o stash (se ainda não foi restaurado), restaura as flags e limpa o journal. Ela pede confirmação modal.
- **Flag divergente:** se uma flag do GitVeil (Skip Worktree ou Assume Unchanged) sumir do índice, por exemplo por uma alteração feita fora da extensão, o status mostra **divergente**. Ao atualizar a view, o GitVeil reaplica a flag automaticamente. Não reaplica quando o arquivo tem alteração staged, quando há operação em andamento ou quando há recuperação pendente; nesses casos o status continua divergente até a situação ser resolvida.
- **Stash não pôde ser removido após restauração bem-sucedida:** o aviso informa o erro; o conteúdo já foi restaurado.
- **Recuperação pendente:** enquanto houver uma transação interrompida, a view **Arquivos ocultos** mostra o item **Recuperação pendente** do repositório, com a lista de caminhos afetados. A informação vem do journal (`.git/gitveil-transaction.json`) e sobrevive ao reinício do VS Code. Ações: **Recuperar conteúdo local**, **Reverter aplicação do stash** e **Abrir pasta de backup**, quando houver backups. Operações protegidas ficam bloqueadas até a recuperação terminar. Se um arquivo de backup tiver sido alterado depois, a extensão não o sobrescreve: copie o conteúdo manualmente a partir da pasta de backup e então recupere. Nada é descartado sem a verificação de que o conteúdo foi restaurado.

## Configurações

| Configuração | Padrão | Efeito |
|---|---|---|
| `gitveil.enabled` | `true` | Quando `false`, a view mostra apenas o aviso de desativação. Os comandos continuam disponíveis. |
| `gitveil.autoRefresh` | `true` | Atualiza a view ao focar a janela e quando `.git/index` ou `.git/info/exclude` mudam. |
| `gitveil.showNotifications` | `true` | Mostra notificações informativas (erros são sempre exibidos). |
| `gitveil.defaultFilterType` | `exclude` | Mecanismo pré-selecionado ao adicionar arquivos. |
| `gitveil.restoreFiltersAfterOperation` | `true` | Após uma operação protegida bem-sucedida, reaplica a configuração do repositório para corrigir divergências. |
| `gitveil.showExternalFlags` | `true` | Mostra flags e linhas de exclude criadas fora do GitVeil. |

As preferências de interface são globais, mas o **estado de cada repositório** (ativo/suspenso e itens) é independente e fica no próprio repositório.

## Garantias de segurança

- Nunca executa comandos destrutivos sem consentimento: nada de `reset --hard`, `checkout --force` ou `clean -fd`.
- Nunca faz stash de todo o projeto: o stash é sempre restrito aos caminhos cadastrados com alterações.
- Nunca remove o stash antes de confirmar a restauração.
- Nunca interpreta falha do Git como sucesso: códigos de saída são verificados e stderr é preservado.
- Processos Git são executados **sem shell** (`execFile` com argv), o que evita injeção de comandos com nomes de arquivo com espaços, acentos ou caracteres especiais.
- Nunca altera arquivos fora do repositório selecionado. Caminhos que escapam da raiz (`..`, absolutos, dentro de `.git`) são rejeitados.
- Dados persistidos e saídas do Git são tratados como entrada não confiável e validados. Um registro ou journal corrompido **gera erro** e não é descartado silenciosamente, para não perder dados.
- Operações Git concorrentes no mesmo repositório são serializadas dentro da extensão.

## Limitações reais das APIs

Esta seção é importante. Leia antes de confiar no GitVeil como fluxo principal.

0. **Um checkout feito fora da GitVeil não é protegido.** O aviso da view ajuda a antecipar o bloqueio, mas não impede a troca. A proteção de checkouts externos (um adaptador via `git.path`) está planejada na issue [#1](https://github.com/mathbreder/gitveil/issues/1), com uma configuração para ligar ou desligar.
1. **Não há API pública para interceptar Pull, Checkout ou Switch do Git nativo.** A extensão **não** usa monkey patching nem sobrescreve comandos internos. Por isso, operações feitas pelo botão nativo de Pull, pelo terminal, por outra extensão ou pela própria UI do Git **não passam pela proteção**. Para ter proteção, use os comandos **GitVeil: Pull/Checkout/Trocar branch protegido**.
2. **Itens nos menus do Git (Source Control) são limitados.** O menu de recurso do SCM é usado para os comandos do submenu, mas a extensão não consegue adicionar entradas dentro do menu Git nativo.
3. **Os menus de contexto não filtram por item.** A API do VS Code não permite `when` dinâmico por arquivo em `explorer/context`, `editor/context` e `scm/resourceState/context`. Por isso, **Ocultar** e **Revelar** aparecem sempre. Quando o arquivo está no estado errado, o comando informa isso sem alterar nada.
4. **Assume Unchanged não é proteção e não é mais oferecido para novos arquivos.** É limitação do próprio Git: o próprio Git pode sobrescrever o arquivo durante Pull ou Checkout.
5. **O `info/exclude` é compartilhado entre worktrees.** Um padrão cadastrado em uma worktree aparece também nas demais, porque o Git usa o mesmo arquivo. Os caminhos são ancorados, mas o efeito é compartilhado. A extensão mantém a união de todas as worktrees para não apagar entradas de outra.
6. **Concorrência entre janelas do VS Code.** A serialização é feita dentro de uma instância da extensão. Duas janelas operando o mesmo repositório ao mesmo tempo não são coordenadas por lock de arquivo.
7. **`stash push --pathspec-from-file`.** Depende de uma versão do Git que suporte a opção. A versão mínima exata não foi verificada; o projeto foi testado apenas com Git 2.56.
8. **Arquivos ignorados e não rastreados não entram no stash.** São protegidos por cópia de backup verificada por tamanho, não por restauração automática. O backup fica em `.git/gitveil/backups/` e nunca é apagado pela extensão.
9. **Operações do Git podem ser recusadas.** Quando há alterações protegidas, a extensão usa stash; se o próprio Git recusar a operação, a extensão mostra o erro e restaura tudo, sem contornar a recusa.
10. **Permissões no Windows.** Erros de permissão são detectados por mensagem do Git (`Permission denied`, `Access is denied`). Não há teste automatizado que simule permissão, porque `chmod` não se aplica ao Windows.
11. **Conflitos de conteúdo em arquivos gerenciados são resolvidos a favor da versão local.** É uma escolha deliberada, para que a personalização local não bloqueie a troca de branch nem seja revelada por marcadores de conflito. A consequência é que a alteração remota não aparece no worktree enquanto o arquivo estiver oculto. Ela continua disponível no índice e no HEAD. A notificação lista os arquivos em que a versão local prevaleceu: confira-os contra o branch de destino se as alterações dele forem importantes, porque a mescla não é feita no worktree.
12. **Renomeações que tiram um arquivo de uma pasta oculta são reportadas.** O aviso informa o caminho antigo e o novo. O arquivo fica visível no novo caminho e precisa ser ocultado novamente, se necessário.
13. **Links simbólicos e Sparse Checkout não foram testados.** O comportamento da extensão com symlinks e com sparse checkout não está verificado por testes automatizados.
14. **Quebras de linha CRLF** são preservadas byte a byte com `core.autocrlf=false` e com `core.autocrlf=true`, nos casos de conflito testados.

## Arquitetura

A extensão segue Clean Architecture, com a regra de dependência apontando para dentro:

```
src/
├── domain/            # entidades, value objects, regras e máquina de estados (sem vscode, Node ou Git)
├── application/       # casos de uso, ports (interfaces) e serviços de orquestração
│   ├── ports/         # GitInspectionPort, GitMutationPort, RegistryPort, JournalPort, ...
│   ├── services/      # FilterEnforcer, RepositoryStore, ProtectionAssessor, RepositoryLock, ...
│   └── usecases/      # AddFilter, RemoveFilter, ProtectedOperation, RecoverTransaction, ...
├── infrastructure/    # adapters: Git CLI, persistência em JSON, info/exclude, backups, relógio/ids
├── composition/       # composition root (createServices): monta adapters e casos de uso
├── presentation/      # TreeView, comandos, diálogos, notificações, i18n (única camada que importa vscode)
└── extension.ts       # ativação: liga apresentação e composição
```

Pontos de design relevantes:

- **Domínio puro:** `FilterTarget`, `FilterEntry`, `RepositoryFilters`, `Transaction` e `RelativePath` são tipos discriminados e imutáveis. Estados como `FilterStatus` e `Transaction.stage` são validados por tabela de transições.
- **Ports pequenos (ISP):** consulta do Git, mutação do Git, registro, journal, arquivo de exclude, sistema de arquivos e decisão do usuário são interfaces separadas.
- **Presentation não decide regras:** comandos resolvem alvos a partir dos argumentos (Uri, `SourceControlResourceState`, nós da TreeView, arrays de seleção múltipla) e delegam aos casos de uso.
- **Composição sem framework de DI:** `createServices` monta tudo por construtor. Os testes de integração usam a mesma composição com adapters reais.
- **Mensagens de erro são códigos tipados** (`UseCaseFailureCode`). O mapa de mensagens é um `Record` tipado, então um código novo sem tradução não compila.

## Persistência

| Dado | Local | Compartilhado entre worktrees? |
|---|---|---|
| Registro de filtros (repositórios, entradas, mecanismo, suspensão, propriedade) | `<git-common-dir>/gitveil/registry.json` | Sim (um arquivo por repositório) |
| Bloco gerenciado do exclude | `<git-common-dir>/info/exclude` | Sim (comportamento do Git) |
| Journal da operação protegida em andamento | `<git-dir>/gitveil-transaction.json` | Não (por worktree) |
| Backups de arquivos não rastreados/ignorados | `<git-dir>/gitveil/backups/<transação>/` | Não |
| Flags do índice | índice de cada worktree | Não |

A persistência fica **dentro do `.git`**, então sobrevive a reinicializações, fechamento e reabertura de projetos, troca de branch e recarga da janela. As escritas são atômicas (arquivo temporário + `rename`).

Divergências entre o registro e o Git real são detectadas a cada atualização e mostradas como **Divergente**. A extensão **não sobrescreve** mudanças externas automaticamente.

## Internacionalização

- Mensagens do código usam `vscode.l10n.t(...)` com literais (necessário para a extração).
- Manifesto: `package.nls.json` (inglês, base) e `package.nls.pt-br.json`.
- Mensagens da extensão: `l10n/bundle.l10n.json` (inglês, base) e `l10n/bundle.l10n.pt-br.json`.
- Idioma detectado automaticamente pelo VS Code; inglês é o fallback.

Testes em `tests/i18n/localization.test.ts` verificam:

- que `pt-br` tem exatamente as mesmas chaves da base;
- que os placeholders `{0}`, `{1}`… são iguais na tradução;
- que **toda** chamada `vscode.l10n.t('…')` do código-fonte existe no bundle (a verificação usa a API do TypeScript, não regex);
- que todo `%chave%` do `package.json` existe nos dois arquivos de manifesto;
- que um texto idêntico ao inglês só aparece para termos técnicos listados explicitamente.

Para adicionar um idioma: copie `bundle.l10n.pt-br.json` e `package.nls.pt-br.json` com o sufixo do novo idioma e traduza. Nenhuma lógica de negócio muda.

## Testes e qualidade

```bash
pnpm run test
```

| Suíte | Arquivos | O que cobre |
|---|---|---|
| Unitários de domínio | `tests/unit/domain/` | Normalização de caminhos, escape do exclude, status derivado, invariantes do agregado, máquina de estados da transação. |
| Unitários de infraestrutura | `tests/unit/infrastructure/` | Decodificação das letras de `ls-files -v` (H, S, h, s), parsers de status/stash/worktree, validação de registro e journal corrompidos. |
| Unitários de apresentação | `tests/unit/presentation/` | Resolução de alvos de menu (Uri, SCM, arrays), repositório dono com aninhamento, agrupamento da TreeView. |
| Integração (Git real) | `tests/integration/filters.integration.test.ts` | Os três mecanismos em repositórios temporários; exclude preservando linhas externas; suspensão e retomada; flags externas; propriedade das flags; caminhos com espaço, acento e glob; persistência entre instâncias; worktrees. |
| Integração (Git real) | `tests/integration/protected-operations.integration.test.ts` | Pull sem alterações (sem stash); stash restrito com restauração de flag; staged e unstaged preservados em checkout; falha da operação com restauração completa; conflito na reaplicação com stash mantido; cancelamento; "continuar sem stash" com confirmação; merge em andamento; backup de não rastreados; editor sujo; recuperação de transação interrompida; troca de branch protegida. |
| Reaplicação de flags divergentes (Git real) | `tests/integration/reapply-divergent.integration.test.ts` | Reaplicação de Skip Worktree e Assume Unchanged após remoção externa da flag; staged não ocultado; entrada suspensa e repositório desligado ignorados; transação pendente; idempotência. |
| Recuperação de conflitos (Git real) | `tests/integration/conflict-recovery.integration.test.ts` | Reverter por caminho com fingerprint, recusa após edição posterior, reaplicação, marcadores de conflito, falhas injetadas (restauração, flags, remoção do stash) com recuperação na segunda tentativa, idempotência, stash do usuário preservado, backup pendente, persistência após reinício e isolamento entre repositórios. |
| i18n | `tests/i18n/localization.test.ts` | Integridade das traduções e dos manifestos. |

Os testes de integração criam repositórios e remotos Git reais em diretórios temporários e os removem ao final. Eles exigem o `git` no `PATH`.

**Cobertura atual:** `pnpm run test:coverage` gera o relatório. A camada `src/extension.ts` é excluída. A camada de apresentação (TreeView e comandos) **não tem teste automatizado de Extension Host**, porque isso exige baixar o VS Code. Ela foi validada por um smoke test manual que ativa a extensão contra um repositório real e executa a TreeView e um comando de menu.

Gate obrigatório antes de qualquer entrega: `pnpm run check`.

## Empacotamento (.vsix) e CI

```bash
pnpm run package     # gera gitveil.vsix (o projeto não tem dependências de runtime)
```

O `.vscodeignore` inclui `out/`, `l10n/`, `package.nls*.json` e `media/`, e exclui fontes, testes, configs e o `pnpm-lock.yaml`.

O `package.json` declara `"private": true` e **não** declara licença, porque ela ainda não foi escolhida. Antes de publicar no Marketplace, defina o `publisher` real e a licença; o `vsce` aceita a ausência de repositório e de licença somente com `--allow-missing-repository` e `--skip-license`, que já estão no script.

O workflow `.github/workflows/ci.yml` roda em cada push na `main` e em cada pull request: instalação com `--frozen-lockfile --engine-strict`, lint, typecheck, testes de i18n, testes completos e build. Ele exige um repositório Git no GitHub para rodar.

## O que não foi implementado

- **Ações em lote por grupo** (ativar/suspender todos os itens de um mecanismo). A ação é opcional no requisito; hoje existe por repositório e por item.
- **Integração com o menu Git nativo** (limitação de API, ver acima).
- **Testes de Extension Host** (exigem download do VS Code).
- **Testes automatizados de falha por permissão** (não reproduzíveis de forma confiável no Windows).
- **Testes de arquivo removido após o cadastro** e de múltiplos repositórios no mesmo workspace. A lógica existe, mas não há teste de integração dedicado para esses dois cenários.
- **Coordenação entre janelas do VS Code** (ver limitações).
