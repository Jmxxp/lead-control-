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

Todos os rateios e comparações monetárias usam centavos inteiros. A hierarquia confirmada é **mês → semanas → dias úteis de segunda a sábado**. A meta mensal configurada é preservada. No início da semana, o saldo mensal é distribuído entre as semanas restantes. Semanas completas têm o mesmo peso de seis dias; semanas parciais na virada do mês recebem o peso proporcional aos dias de segunda a sábado que pertencem ao mês.

Um feriado ou fechamento parcial **não reduz a cota destinada à semana**. A diária é o saldo dessa cota até ontem dividido pelos dias abertos restantes da semana, incluindo hoje. Exemplo: cota semanal de R$ 24.000, sem vendas, resulta em R$ 4.000 por dia com seis dias abertos e R$ 4.800 com cinco. Semanas inteiras sem expediente têm peso zero, para que o sistema distribua o saldo entre semanas em que ainda será possível vender. Se não restar nenhum dia aberto no mês, a diária fica zero e o saldo mensal não alocado permanece explícito na resposta.

Os contadores `workdays_*` continuam informando os dias efetivamente abertos, usados nas diárias e na projeção. Os campos `week_allocation_workdays` e `month_allocation_workdays_from_week_start` informam os pesos usados para distribuir a cota semanal. A estratégia `weekly_goal_strategy = remaining_month_nominal_week_quotas_v2` identifica o cálculo corrigido. Com feriados cadastrados e uma resposta antiga sem essa estratégia, o frontend recalcula a cota e a diária localmente, em vez de confiar na proporção antiga de dias abertos.

No dia da primeira configuração mensal, as vendas anteriores à configuração já participam da formação do alvo. Para não descontá-las duas vezes, somente as vendas posteriores consomem esse novo alvo diário. O cartão mostra o realizado usado nessa comparação e, separadamente, o total vendido hoje e o valor anterior à configuração. Nos outros dias, a comparação usa todo o realizado do dia.

A diária individual é rateada pelo déficit mensal de cada vendedor no início do dia. A soma dos alvos individuais deve fechar com o alvo coletivo, inclusive os centavos. O desempate usa o ID do profissional e não a ordem da fila. Vendas novas durante o dia reduzem os saldos sem mover os alvos.

O cartão exibe saldos pessoais assinados: o excedente de um vendedor compensa parte da falta de outro no total da equipe. Portanto, somar apenas os valores com “Falta” não representa o saldo coletivo. As vendas de profissionais fora dos participantes também entram no total da loja e aparecem em uma linha própria. Uma diferença negativa entre os realizados individuais e o coletivo aparece como ajuste de conciliação, sem ser ocultada.

O cadastro retroativo sempre atualiza o calendário e refaz as contas na resposta de salvamento. Se o feriado já passou, a diária atual pode ficar igual: a necessidade de recuperar o que deixou de ser vendido já está no saldo semanal, e o dia passado já estava fora dos dias restantes. Isso evita cobrar a mesma diferença duas vezes. Um fechamento futuro na semana preserva a cota semanal e aumenta a diária dos dias abertos. Fechar hoje zera a diária de hoje e transfere o saldo aos dias abertos seguintes. A projeção mensal acompanha a nova contagem de dias úteis. O calendário atual não permite editar meses encerrados.

## Auditoria de 13/11/2026

Foram reproduzidos e corrigidos os seguintes problemas:

- O feriado reduzia a quantidade de dias usada para repartir a meta mensal entre semanas, diminuindo também a cota da semana afetada. Isso contrariava a regra confirmada pelo responsável: a semana precisa conservar sua cota e distribuí-la por menos dias abertos. O rateio semanal agora usa os pesos nominais das semanas com expediente; somente a divisão em diárias usa os dias efetivamente abertos.
- Banco e frontend usavam pesos diferentes na diária individual. Com a mesma meta coletiva de R$ 2.424,96, o SQL dividia R$ 2.359,48 / R$ 65,48, enquanto a tela dividia R$ 1.308,94 / R$ 1.116,02. A migration `20261113144514_stabilize_good_morning_goal_apportionment.sql` unifica o rateio pelo déficit mensal e estabiliza os centavos independentemente da fila.
- No dia da configuração, o cartão mostrava o realizado integral junto de um saldo que usava apenas vendas posteriores ao corte. Agora os números da comparação usam a mesma base, com os totais anteriores identificados.
- Respostas parciais podiam manter o total anterior mesmo recebendo vendas novas dos vendedores. A normalização agora aplica os deltas em centavos, preservando o realizado de profissionais fora da equipe atual. Totais explícitos retornados pelo servidor continuam autoritativos.
- Alvos semanais individuais inconsistentes de respostas antigas podiam divergir do alvo coletivo. A apresentação reconcilia o rateio em centavos quando a soma não fecha.
- A validação de configuração comparava valores decimais e podia aceitar diferença de R$ 0,01. A soma, a prévia e a gravação agora comparam centavos inteiros.
- Quando não havia mais dias abertos e a primeira configuração havia ocorrido naquele dia, o saldo mensal não alocado podia usar o realizado antigo do snapshot. Esse saldo agora usa as vendas mensais atualizadas e zera quando a meta é atingida.

O cadastro retroativo já era aceito, e o calendário era recalculado. A investigação identificou que a fórmula aplicada após esse recálculo reduzia a cota semanal com o feriado. Portanto, validar apenas a gravação e a redução dos contadores de dias não era suficiente: os testes agora exigem também que o feriado parcial preserve a meta semanal e aumente a diária quando reduz os dias abertos restantes.

Uma simulação para 13/11/2026 também mostrou que a necessidade mensal dividida diretamente pelos dias restantes pode ser diferente da diária calculada pelo saldo semanal, mesmo com vendas corretas. Essa alternativa foi descartada após o responsável confirmar que a divisão deve seguir mês → semanas → dias úteis. O número de vendedores continua afetando somente as parcelas individuais, sem dividir novamente a meta coletiva. Nenhum exemplo sintético identifica os valores reais da Loja 2.

Validação: 170 testes frontend aprovados, incluindo 23 testes novos; teste SQL determinístico executado em PostgreSQL embarcado/PGlite; 224 cenários cruzados entre frontend e SQL, com quatro meses, feriados, valores variados e primeiro dia de configuração. Foram simulados os 12 meses de 2026 em dois calendários cada (730 datas), confirmando que cumprir as diárias alcança a meta mensal até o último centavo, mesmo com a última semana inteira fechada. Outros 253 cenários confirmaram que retirar um dia futuro da semana preserva sua cota e aumenta a diária. A apuração SQL também foi exercitada isoladamente com limites de dia/mês em São Paulo, centavos, isolamento entre lojas e administradores, vendas sem profissional, registros retroativos e retirada de uma compra da apuração.

Não houve aplicação em produção. O único projeto disponível na conexão Supabase desta sessão difere do projeto configurado no aplicativo. Os números e feriados específicos da Loja 1 e da Loja 2 permanecem pendentes de conferência no projeto correto.

## Conferência de domingos

Após o relato da Loja 1, foram conferidas as 365 datas de 2026 no frontend e nas funções SQL, tanto antes quanto depois da nova correção. Os 52 domingos ficaram fora dos contadores mensais, dos pesos semanais e dos divisores da diária; a meta diária no domingo foi zero. Em 13/11 restam dois dias úteis na semana (sexta e sábado), em 14/11 resta um, e em 15/11 não resta nenhum. Novembro tem 25 dias de segunda a sábado antes dos feriados. Também foi validada a virada de sábado para domingo no fuso de São Paulo.

O período semanal pode terminar no domingo para delimitar as vendas daquela semana, mas essa data não entra como dia útil no divisor. A versão inicial de 21/08/2026 usava dias corridos; a migration de 01/09/2026 substituiu essa regra por segunda a sábado. Sem acesso à versão instalada no banco da Loja 1, não é possível atribuir o relato a uma versão antiga. Esta conferência acrescentou dois testes frontend e não alterou o cálculo de produção.

## Verificação local

```sh
node --test tests/frontend/attendances-closed-days.test.js
node --test tests/frontend/attendances-good-morning-goals.test.js tests/frontend/attendances-calculation-audit.test.js
node --check assets/js/attendances.js
git diff --check
```

O teste SQL `tests/sql/good-morning-calendar-calculation-regression.sql` deve ser executado após a nova migration, seguindo o guia em `tests/sql/README.md`. Usa somente JSON sintético e encerra com `ROLLBACK`.
