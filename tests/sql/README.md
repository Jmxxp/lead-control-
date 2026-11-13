# Testes manuais de integração SQL

Estes testes não são executados automaticamente pela CI. Os arquivos que criam
fixtures são transacionais e encerram com `ROLLBACK`, mas devem ser executados
preferencialmente em ambiente local ou de staging com o schema atual. Alguns
cenários de Prospecções também exigem pelo menos um Admin ativo.

Exemplo:

```bash
supabase db query --local --file tests/sql/attendance-multiple-orders-cancellation.sql
```

Os dois testes de Prospecções que antes ficavam na raiz também estão aqui:

- `prospection-configuration-batch.sql`
- `prospection-backup-import.sql`

Em 8 de outubro de 2026, ambos passaram no projeto vinculado e as fixtures foram
revertidas pelo `ROLLBACK` final.

Novos testes de banco devem permanecer nesta pasta; migrations pertencem somente
a `supabase/migrations/`.

`good-morning-included-in-attendance.sql` valida a inclusão do Bom Dia Vendedor
em Atendimentos após a migration de inclusão: ausência de cota própria, contagem
única de módulos adicionais, compatibilidade das RPCs, trocas de módulos após
downgrade e isolamento de cotas entre agências. O cenário encerra com `ROLLBACK`.

`admin-login-blocking-and-account-deletion.sql` valida bloqueio e desbloqueio
de logins, revogação de sessões, permissão exclusiva do Admin e exclusão de
agências/lojas com atendimentos cancelados. Também verifica a preservação dos
históricos de auditoria e evidências jurídicas. Requer a migration de bloqueio
de login e encerra com `ROLLBACK`.

`good-morning-calendar-calculation-regression.sql` valida os cálculos do Bom Dia
Vendedor após `20261113144514_stabilize_good_morning_goal_apportionment.sql`.
Usa apenas JSON sintético, sem usuários ou dados de lojas. Confere o rateio
diário pelo déficit mensal, soma dos alvos e saldos em centavos, independência
da fila e redistribuição do saldo mensal na abertura de cada dia. Confere também
feriado retroativo com e sem corte da primeira configuração, aumento da diária
quando há menos dias abertos, redistribuição de semanas inteiramente fechadas,
vendas preservadas e calendário sem dias restantes. Encerra com `ROLLBACK`.

`good-morning-month-opening-balance.sql` reproduz a divergência entre cota
semanal antiga e necessidade mensal, sem usar IDs ou dados pessoais de lojas.
Valida a diária diretamente pelo saldo mensal até ontem, o saldo semanal
replanejado, estabilidade intradiária, feriado futuro, snapshot e o centavo
que seria perdido por um arredondamento intermediário. Encerra com `ROLLBACK`.
