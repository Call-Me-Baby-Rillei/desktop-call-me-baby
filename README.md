# Call Me Baby Desktop

Prova de conceito para Windows x64 e macOS Apple Silicon. Tauri 2 abre a interface React/Vite. O Rust autentica na API Go, controla a presença por WebSocket e conecta uma única sala do LiveKit Rust SDK. Não há SDK de mídia em JavaScript. Cadastro e emissão de convites continuam na web.

## Rodar

Use Node 22, Rust estável atualizado e os [pré-requisitos do Tauri](https://v2.tauri.app/start/prerequisites/). Windows requer a ferramenta MSVC de C++ com Windows SDK e WebView2. No Mac use as ferramentas do Xcode. A primeira compilação baixa o libwebrtc e pode levar vários minutos.

Na pasta desktop, execute:

```sh
npm ci
npm run tauri -- dev
```

Por padrão o app fala com o grupo real em callmebaby.rillei.cloud. Para testar contra a pilha local da pasta acima, suba o Compose de desenvolvimento e a API Go conforme o README de backend. Execute `npm run tauri -- dev --features local`. Esse modo usa 127.0.0.1 nas portas 8080 e 7880. Não precisa do Next.js em execução se já houver uma conta cadastrada.

Use e-mail ou usuário e senha. A opção de manter a sessão salva somente o cookie no cofre do sistema. O Rust envia o Origin da aplicação web correspondente e reutiliza o contrato de autenticação. Nunca configure chaves de administração do LiveKit no cliente. O cookie não passa pelo React. A senha é enviada pela interface ao comando Rust e não é persistida.

## Testar com dois computadores

1. Abra o desktop em um computador e o site em outro, com contas distintas. Conecte fones e autorize o microfone. Escolha um servidor e entre no mesmo canal de voz. Confira voz bidirecional, quem está falando, silenciar e ensurdecer.
2. No desktop, clique em Compartilhar janela e selecione uma janela de teste. No macOS permita a gravação de tela se solicitado e reabra o app se necessário. A listagem é local. Só a escolha explícita anuncia a transmissão.
3. Aguarde sem espectadores. O capturador ativo e a publicação de tela só são criados quando o servidor sinaliza demanda. O app confere ID e título da janela antes de cada início. Se o título mudar em espera, selecione a janela novamente.
4. Clique em Assistir no site. Ao parar, o anúncio deve permanecer e a publicação sair. Encerre o anúncio. Inverta os papéis e compartilhe uma aba do navegador com som. Assista no desktop, alterne o áudio da transmissão e feche o player. A voz continua.
5. Saia da sala e entre novamente. Não deve haver seleção nem anúncio restaurados. Para revogar a sessão use Sair da conta.

## Métricas

Cada chamada grava um CSV no próprio computador, com uma linha a cada 2 segundos. Nada é enviado pela rede. O arquivo não contém nomes, contas ou títulos de janela. O app mantém as 20 chamadas mais recentes. Use **Abrir métricas** durante a chamada para abrir a pasta:

- Windows: `%LOCALAPPDATA%\cloud.rillei.callmebaby\logs\metricas`
- macOS: `~/Library/Logs/cloud.rillei.callmebaby/metricas`

| Colunas | Significado |
| --- | --- |
| `transmissao`, `assistindo` | Estado no momento: `nenhuma`, `anunciada` (sem público) ou `ativa`; 1 se há player aberto |
| `cpu_app_pct`, `cpu_total_pct` | Uso em % da máquina inteira, não de um núcleo |
| `*_motor_*`, `*_interface_*` | Processo principal em Rust e processos filhos, que no Windows são os do WebView2. `*_app_*` é a soma |
| `ram_*_mb` | No Windows, conjunto de trabalho privado, como no Gerenciador de Tarefas. Fica vazio antes do Windows 10 22H2. No macOS, memória residente |
| `medicao_ms` | Custo de cada leitura de CPU e RAM |
| `envio_encoder`, `envio_hardware` | Encoder em uso e se ele é de hardware. `OpenH264` codifica na CPU |
| `envio_gpu_aviso` | Motivo de a transmissão não usar a GPU. Vazio quando não houve falha |
| `captura_ms`, `conversao_ms`, `codificacao_ms` | Tempo médio por quadro. A conversão inclui a redução para 720p ou 1080p |
| `captura_fps`, `envio_fps` | Quadros convertidos e quadros codificados por segundo |
| `envio_limitacao` | O que reduz a qualidade: `nenhuma`, `cpu`, `rede` ou `outra` |
| `apresentacao_ms` | Tempo médio para converter e desenhar cada quadro recebido |

No macOS, os processos do WebView não são filhos do app e ficam fora da soma. O CSV não mede FPS do jogo nem uso de GPU. Registre ambos com uma ferramenta externa, como o CapFrameX ou o PresentMon, e cruze pela coluna `hora`.

## Gerar o aplicativo


- Windows x64, a partir do Windows: `npm run tauri -- build --bundles nsis`. Saída em `src-tauri/target/release/bundle/nsis/`. Para publicar uma versão, veja Publicar atualização.
- Mac Apple Silicon: `npm run tauri -- build --bundles app`. Saída em `src-tauri/target/release/bundle/macos/Call Me Baby.app`.

Os builds locais não são assinados e não publicam atualização. O instalador não tem certificado Authenticode, então o SmartScreen pode exibir um aviso.

## Publicar atualização

O app procura uma versão nova ao abrir e ao sair da sala. A pessoa clica em **Atualizar** e ele baixa, confere a assinatura, instala e reabre. Nunca atualiza durante uma chamada. Só há atualização para Windows x64.

1. Em Actions → Windows x64, clique em **Run workflow**. A versão é 0.1.N, em que N é o número da execução.
2. O workflow cria um **rascunho** em Releases. Ninguém recebe nada ainda. Baixe o instalador do rascunho e teste.
3. Se estiver bom, edite o rascunho e clique em **Publish release**. Os apps instalados passam a oferecer essa versão. Se não estiver, apague o rascunho.

O repositório precisa ser público para os apps baixarem a release. O instalador mais recente fica em `https://github.com/Call-Me-Baby-Rillei/desktop-call-me-baby/releases/latest/download/Call-Me-Baby-Setup.exe`.

A chave privada que assina as atualizações fica fora do repositório e no secret `TAURI_SIGNING_PRIVATE_KEY`. Guarde uma cópia segura. Sem ela, os apps já instalados não aceitam novas versões. Quem a obtiver pode assinar um instalador falso.

## Limites do protótipo

- Usa os dispositivos padrão e o módulo de áudio nativo do libwebrtc. Sem seletor de dispositivo ou ganho individual. No Windows, o app pede ao sistema que não reduza o volume dos outros programas durante a chamada. Ensurdecer remove as assinaturas de áudio e mantém o estado do microfone.
- Captura somente janela, sem áudio local do jogo. Teto de 720p com 3,5 Mbps ou 1080p com 6 Mbps, sempre a 30 fps, camada única, preferência H.264. Conversão I420 e apresentação em framebuffer nativo usam CPU. Nenhum quadro atravessa a ponte JS. O custo da codificação por GPU em jogo e 60 fps ainda precisam ser medidos.
- No Windows, o vídeo é codificado pela placa de vídeo via Media Foundation (`src-tauri/src/media_foundation.rs`) e entregue pronto ao WebRTC. Sem GPU compatível, ou se ela falhar durante a transmissão, o app publica de novo com o `OpenH264`. Cada nova transmissão volta a tentar a GPU. No macOS, o próprio WebRTC usa o VideoToolbox.
- Para ensaiar esse caminho no Mac, `TEST_ENCODED` aponta para um H.264 Annex B de 1920x1080 com AUD em `tests/run.sh`. `TEST_ENCODED_FAIL=120` simula a falha da GPU após 120 quadros.
- Recebe uma tela por vez com som opcional. A política verifica dono, revisão, origem e SID. O primeiro quadro apresentado confirma reprodução. Sem imagem em 10 segundos a escolha é cancelada. O fechamento do player encerra a assinatura. Perder a conexão exige nova entrada.
- A captura usa o DesktopCapturer do SDK. Teste janelas protegidas e jogos em tela cheia exclusiva antes de contar com a captura. Não há fallback automático para o monitor.

## Validação

```sh
TAURI_SIGNING_PRIVATE_KEY_PATH=~/.tauri/callmebaby.key bash tests/update.sh
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets --features local -- -D warnings
```

O teste de interoperabilidade requer as pastas backend e frontend irmãs, dependências npm do frontend instaladas, Docker Compose, Bash, OpenSSL e Google Chrome. Rode `bash tests/run.sh`. O script usa portas de loopback 13000, 14443, 17880 a 17882 e 18080. O Chrome de teste aponta os nomes cmb.test para um proxy TLS local com certificado efêmero. A API, o app web, o PostgreSQL temporário e o SFU ficam isolados da produção. A exceção de certificado fica restrita ao navegador de teste. O ensaio usa sinais sintéticos e o motor Rust sem a janela gráfica, sem acesso ao microfone físico ou à tela do usuário.
