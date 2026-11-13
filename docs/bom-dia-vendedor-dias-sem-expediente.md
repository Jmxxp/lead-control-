# Bom Dia Vendedor — dias sem expediente

O calendário de dias sem expediente faz parte da mesma configuração de meta, divisão e fila. Admin e a própria loja podem editar; Agência permanece somente leitura.

O Bom Dia Vendedor integra a licença de módulos adicionais e fica disponível quando Atendimentos está ativo. Não possui cota nem licença separadas. Essa regra exige a migration de inclusão e o contrato de acesso v3; em bancos anteriores, a disponibilidade legada continua sendo respeitada até a atualização.

## Contrato do frontend

- O workspace informa `closed_days_configuration_available: true` somente quando a RPC atômica v2 está instalada.
- `closed_days` é um array ordenado de `{ date: "YYYY-MM-DD", reason: "texto" }`.
- A gravação usa `lc_save_good_morning_seller_settings_v2` com `p_closed_days` junto de meta e alocações.
- Se a capability ainda estiver ausente, o calendário fica bloqueado e o frontend usa a RPC v1 apenas para meta e fila; a RPC v1 deve preservar os dias já cadastrados.
- Se a capability estiver ativa e a RPC v2 falhar ou estiver ausente, não há fallback para v1. Assim, nenhuma parte da configuração é salva separadamente.

## Regras

- Somente datas do mês corrente retornado pelo servidor.
- Segunda-feira a sábado; domingo já é excluído automaticamente.
- Datas únicas, no máximo 31 entradas.
- Motivo opcional, com até 160 caracteres; vazio é normalizado para `Sem expediente`.
- Uma data fechada sai de todos os contadores de dias usados nas metas mensal, semanal e diária.
- Atendimentos e vendas feitos nessa data continuam registrados e somados normalmente; o bloqueio altera somente o calendário de metas.
- Datas anteriores a hoje, dentro do mês corrente, também são aceitas. Salvar ou remover um feriado retorna o calendário atualizado e recalcula as metas na mesma resposta; não é necessário refazer os atendimentos.

## Como conferir as contas

Todos os rateios e comparações monetárias usam centavos inteiros. A meta mensal configurada é preservada. Na abertura de cada dia, o sistema distribui o saldo necessário para fechar o mês entre todos os dias abertos restantes, de segunda a sábado, excluindo feriados e fechamentos.

O saldo de abertura é a meta mensal menos as vendas até ontem. A diária é esse saldo dividido pelos dias abertos restantes do mês, incluindo hoje. A meta semanal contém o realizado da semana até ontem mais a parcela do saldo mensal destinada aos dias abertos restantes daquela semana. Assim, as semanas acompanham a necessidade atual do mês, sem deixar uma diária artificialmente baixa porque a cota semanal anterior estava quase cumprida.

O cálculo diário divide diretamente o saldo mensal, evitando a diferença de um centavo que pode surgir ao arredondar primeiro uma parcela semanal e dividi-la novamente. Vendas feitas hoje reduzem o valor que falta, mantendo os alvos de hoje fixos durante o expediente. Ao abrir um novo dia, a falta ou o excesso dos dias anteriores é redistribuído automaticamente.

Os contadores `workdays_*` informam os dias efetivamente abertos. A estratégia autoritativa é `goal_rebalance_strategy = remaining_month_opening_balance_v3`, também publicada em `daily_goal_strategy`. Os marcadores antigos `goal_strategy` e `weekly_goal_strategy` são preservados para que navegadores já abertos aceitem os novos alvos. O frontend atualizado confia somente na estratégia v3; diante de uma resposta antiga, refaz o cálculo mensal localmente. Os pesos nominais `week_allocation_workdays` e `month_allocation_workdays_from_week_start` permanecem apenas como referência de compatibilidade e não dirigem os alvos.

No dia da primeira configuração mensal, as vendas anteriores à configuração já participam da formação do alvo. Para não descontá-las duas vezes, somente as vendas posteriores consomem esse novo alvo diário. O cartão mostra o realizado usado nessa comparação e, separadamente, o total vendido hoje e o valor anterior à configuração. Nos outros dias, a comparação usa todo o realizado do dia.

A diária individual é rateada pelo déficit mensal de cada vendedor no início do dia. A soma dos alvos individuais deve fechar com o alvo coletivo, inclusive os centavos. O desempate usa o ID do profissional e não a ordem da fila. Vendas novas durante o dia reduzem os saldos sem mover os alvos.

O cartão exibe saldos pessoais assinados: o excedente de um vendedor compensa parte da falta de outro no total da equipe. Portanto, somar apenas os valores com “Falta” não representa o saldo coletivo. As vendas de profissionais fora dos participantes também entram no total da loja e aparecem em uma linha própria. Uma diferença negativa entre os realizados individuais e o coletivo aparece como ajuste de conciliação, sem ser ocultada.

O cadastro retroativo sempre atualiza o calendário e refaz as contas na resposta de salvamento. Um feriado já passado pode manter a diária atual: a falta ou o excesso já está nas vendas acumuladas, e esse dia já estava fora dos dias restantes. Um fechamento futuro reduz o divisor mensal e aumenta a diária, mesmo quando pertence a outra semana. Fechar hoje zera a diária de hoje e transfere a necessidade aos dias abertos seguintes. Uma semana inteira sem expediente tem meta semanal zero; se a semana teve expediente e apenas terminou, preserva-se o realizado anterior a hoje. Sem nenhum dia aberto restante no mês, a diária fica zero e o saldo mensal não alocado permanece explícito. A projeção acompanha o calendário atualizado. O calendário atual não permite editar meses encerrados.

## Auditoria de 13/11/2026

Foram reproduzidos e corrigidos os seguintes problemas:

- O sistema calculava a diária pelo saldo de uma cota semanal formada no início da semana. A conferência posterior dos dados reais demonstrou que essa regra deixava uma diária abaixo da necessidade de fechamento do mês. A correção final redistribui o saldo mensal na abertura de cada dia e atualiza a parcela da semana junto dela.
- Banco e frontend usavam pesos diferentes na diária individual. Com a mesma meta coletiva de R$ 2.424,96, o SQL dividia R$ 2.359,48 / R$ 65,48, enquanto a tela dividia R$ 1.308,94 / R$ 1.116,02. A migration `20261113144514_stabilize_good_morning_goal_apportionment.sql` unifica o rateio pelo déficit mensal e estabiliza os centavos independentemente da fila.
- No dia da configuração, o cartão mostrava o realizado integral junto de um saldo que usava apenas vendas posteriores ao corte. Agora os números da comparação usam a mesma base, com os totais anteriores identificados.
- Respostas parciais podiam manter o total anterior mesmo recebendo vendas novas dos vendedores. A normalização agora aplica os deltas em centavos, preservando o realizado de profissionais fora da equipe atual. Totais explícitos retornados pelo servidor continuam autoritativos.
- Alvos semanais individuais inconsistentes de respostas antigas podiam divergir do alvo coletivo. A apresentação reconcilia o rateio em centavos quando a soma não fecha.
- A validação de configuração comparava valores decimais e podia aceitar diferença de R$ 0,01. A soma, a prévia e a gravação agora comparam centavos inteiros.
- Quando não havia mais dias abertos e a primeira configuração havia ocorrido naquele dia, o saldo mensal não alocado podia usar o realizado antigo do snapshot. Esse saldo agora usa as vendas mensais atualizadas e zera quando a meta é atingida.

O cadastro retroativo já era aceito e o calendário era recalculado. A falha principal do caso real estava no horizonte usado para distribuir o saldo. Os testes agora validam o saldo mensal até ontem, o divisor dos dias abertos restantes e a manutenção do alvo durante as vendas do dia, além da gravação do calendário.

A hipótese inicial de preservar uma cota semanal nominal não foi implantada no banco. Depois que o acesso ao projeto correto foi liberado, os dados reais permitiram reproduzir a divergência e demonstraram que essa hipótese não resolveria a diária esperada. A implementação final mantém a visão de mês, semana e dia com redistribuição diária do saldo mensal. O número de vendedores afeta somente as parcelas individuais, sem dividir novamente a meta coletiva.

Validação: 177 testes frontend aprovados, incluindo 49 cenários do Bom Dia Vendedor; duas suítes SQL executadas em PostgreSQL embarcado/PGlite; 224 cenários cruzados entre frontend e SQL, com quatro meses, feriados, valores variados e primeiro dia de configuração. Foram simulados os 12 meses de 2026 em dois calendários cada (730 datas), confirmando que cumprir as diárias alcança a meta mensal até o último centavo, mesmo com a última semana inteira fechada. Outros 253 cenários confirmaram que retirar um dia futuro aumenta a diária e redistribui a parcela semanal. A apuração SQL também foi exercitada isoladamente com limites de dia/mês em São Paulo, centavos, isolamento entre lojas e administradores, vendas sem profissional, registros retroativos e retirada de uma compra da apuração.

O acesso ao projeto correto foi restabelecido durante a investigação. Em 13/11/2026, a migration `20261113144514_stabilize_good_morning_goal_apportionment.sql` foi aplicada no projeto configurado no aplicativo. Os agregados reais das cinco lojas configuradas foram conferidos antes e depois; frontend publicado e versão atual concordaram com o novo cálculo. O histórico da migration foi alinhado à versão local, e as permissões existentes das funções foram preservadas. Não foram reaplicadas migrations de outros módulos nem alterados os registros de vendas. As verificações de segurança não apontaram novos avisos nas funções modificadas.

## Conferência de domingos

Após o relato da Loja 1, foram conferidas as 365 datas de 2026 no frontend e nas funções SQL, tanto antes quanto depois da nova correção. Os 52 domingos ficaram fora dos contadores mensais, dos pesos semanais e dos divisores da diária; a meta diária no domingo foi zero. Em 13/11 restam dois dias úteis na semana (sexta e sábado), em 14/11 resta um, e em 15/11 não resta nenhum. Novembro tem 25 dias de segunda a sábado antes dos feriados. Também foi validada a virada de sábado para domingo no fuso de São Paulo.

O período semanal pode terminar no domingo para delimitar as vendas daquela semana, mas essa data não entra como dia útil no divisor. A versão inicial de 21/08/2026 usava dias corridos; a migration de 01/09/2026 substituiu essa regra por segunda a sábado. A consulta ao histórico do banco confirmou que a versão com exclusão de domingos já estava instalada. Esta conferência acrescentou dois testes frontend.

## Verificação local

```sh
node --test tests/frontend/attendances-closed-days.test.js
node --test tests/frontend/attendances-good-morning-goals.test.js tests/frontend/attendances-calculation-audit.test.js
node --check assets/js/attendances.js
git diff --check
```

Os testes SQL `tests/sql/good-morning-calendar-calculation-regression.sql` e `tests/sql/good-morning-month-opening-balance.sql` devem ser executados após a migration, seguindo o guia em `tests/sql/README.md`. Usam somente JSON de teste e encerram com `ROLLBACK`.
