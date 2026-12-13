-- F5. Count each browser identity once, even with several sessions or saves.
-- Like SessionManager, compare the stored UTC expiry at millisecond precision.
with counts as (
  select count(*) as unbound_actors,
         count(*) filter (where exists (
           select 1 from "QuickSplitSave" q where q."actorId" = a.id
         )) as with_quick_split_state
  from "Actor" a
  where not exists (select 1 from "Member" m where m."actorId" = a.id)
    and not exists (
      select 1 from "Session" s
      where s."actorId" = a.id and s."revokedAt" is null
        and s."expiresAt" > date_trunc('milliseconds', current_timestamp at time zone 'UTC')
    )
)
select unbound_actors, with_quick_split_state,
       unbound_actors - with_quick_split_state as without_quick_split_state
from counts;
