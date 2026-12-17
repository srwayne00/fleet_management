# Frota em Dia

Site responsivo para gestão de frota, feito para usar no navegador do computador ou do celular. A frota começa com sete veículos e permite adicionar outros. Cada veículo tem ficha técnica para pneus, óleos, fluido de freio, filtros, cabos e velas, além de manutenções identificadas e histórico de serviços realizados com custos de peças e mão de obra. A aba **Checklist** registra data, veículo, motorista, quilometragem, local estimado, nível do óleo, arrefecimento, água do para-brisa, pneus, estepe, kit estepe, vidros e observações. Ao salvar o checklist, a quilometragem e o local estimado atualizam os campos correspondentes na ficha do veículo.

Veículos podem ser arquivados para removê-los da frota ativa sem apagar seus históricos vinculados. Manutenções identificadas podem ser movidas para o histórico de serviços realizados pelo botão **Mover para realizadas**; a data e os custos podem ser conferidos antes de salvar.

O campo **Local** identifica onde o veículo está alocado e aparece no resumo da frota no lugar do indicador de situação.

Na ficha do veículo, o botão de exportação gera um arquivo PDF. Na tela de checklists, o botão **Baixar Excel (.xlsx)** exporta o período selecionado como uma planilha `.xlsx` compatível com Excel.

Datas em registros, vencimentos e formulários seguem o formato `dd.Mmm.yy` (por exemplo, `16.Dez.26`). Nos formulários, o ícone de calendário abre o seletor nativo do navegador.

Os dados ficam salvos no aparelho e podem sincronizar entre aparelhos conectados à mesma conta Supabase. O site também pode ser instalado opcionalmente na tela inicial do Android, mas não é necessário instalar nada para usá-lo.

## Executar e acessar

Sirva esta pasta por HTTPS ou por `localhost` (o site não funciona abrindo o HTML diretamente como arquivo). Acesse o endereço pelo navegador do computador ou do celular. Para disponibilizar o site pela internet, publique os arquivos em uma hospedagem com HTTPS.

No Chrome do Android, se quiser, use **Instalar aplicativo** ou **Adicionar à tela inicial** no menu do navegador.

## Ativar sincronização

1. Crie um projeto no [Supabase](https://supabase.com/).
2. No SQL Editor do projeto, execute [`supabase/schema.sql`](./supabase/schema.sql). Se a sincronização Supabase já estiver configurada, execute o script novamente para habilitar a sincronização dos novos checklists.
3. Na aplicação, abra o botão de configurações e informe a URL do projeto e a chave pública (`anon` ou `publishable`).
4. Salve a configuração e entre ou crie uma conta com e-mail e senha. Use a mesma conta nos outros aparelhos.

As políticas RLS restringem cada linha ao usuário autenticado. Não use a chave `service_role` no site. A confirmação de e-mail pode ser exigida conforme a configuração de autenticação do projeto Supabase.

Sem conexão de conta, o site continua utilizável neste aparelho; a sincronização entre aparelhos só fica disponível depois da configuração do Supabase.
