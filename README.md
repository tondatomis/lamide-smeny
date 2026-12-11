# LAMIDE Směny

Webová aplikace pro plánování směn kurýrů (rohlik.cz). Kurýři si volí preferované směny,
administrátor spravuje typy směn a garance a jedním tlačítkem spustí **Reorganizaci** –
optimální přidělení směn (max. pokrytí garancí, férovost, minimum downgradů).

- Node 22 + Express, PostgreSQL (`pg`), bez build kroku (vanilla JS/ES moduly v `public/`)
- Přihlášení přes podepsanou httpOnly cookie, hesla `bcryptjs`
- Světlý/tmavý režim, plně responzivní (měsíc jako mřížka 7 sloupců i na mobilu)

## Lokální spuštění

Potřebujete Node 22 a běžící PostgreSQL.

```bash
npm install
DATABASE_URL=postgresql://postgres@127.0.0.1:5432/smeny \
ADMIN_USERNAME=admin ADMIN_PASSWORD=admin123 \
SESSION_SECRET=dev PORT=3000 npm start
```

Aplikace běží na <http://localhost:3000>. Schéma databáze se vytvoří automaticky při startu
a pokud v databázi ještě není žádný admin, vytvoří se z `ADMIN_USERNAME` / `ADMIN_PASSWORD`.

| Proměnná | Popis |
|---|---|
| `DATABASE_URL` | připojení k PostgreSQL (mimo localhost se zapne SSL) |
| `SESSION_SECRET` | tajný klíč pro podpis přihlašovací cookie |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | výchozí admin (jen při prvním startu) |
| `PORT` | port serveru (výchozí 3000) |

Testy: `npm test` (reorganizační algoritmus). Integrační testy API běží navíc s
`TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/smeny_test npm test` (databázi promažou).

## První kroky

1. Přihlaste se jako administrátor.
2. **Generování směn** → přidejte typy směn (1K–5K, např. `2K 5:30`, `3K 8:00`, `4K 5:00`), u každého
   typu zadejte **počet směn denně** (garance platí stejně pro všechny dny měsíce) a klikněte **Uložit garance**.
3. **Kurýři** → přidejte kurýry: jméno a unikátní 5místné ID (zadává admin, lze později upravit).
4. Plánování měsíce M+1 je otevřené 1.–7. dne měsíce M (Europe/Prague), jinak je uzamčené. Výjimku
   povolíte v **Nastavení → Uzamčení plánování → Ručně otevřít plánování**.
5. Kurýr se přihlásí jménem + ID, v kalendáři klikne na den a zvolí jednu směnu; nastaví
   „Kolik směn chci reálně odjet“.
6. Admin v Kalendáři spustí **Reorganizace**, přepíná **Původní ↔ Reorganizované**, upravuje
   přidělení v detailu dne a tlačítkem **Zveřejnit kurýrům** zpřístupní rozpis kurýrům.

## Nasazení na Render

1. Nahrajte repozitář na GitHub.
2. Na [Render](https://render.com) zvolte **New → Blueprint** a vyberte repozitář – `render.yaml`
   vytvoří free web service a free PostgreSQL a propojí `DATABASE_URL`.
3. `SESSION_SECRET` a `ADMIN_PASSWORD` se vygenerují automaticky; heslo admina najdete
   v **Environment** webové služby (po přihlášení ho změňte v Nastavení).
4. Health check: `/healthz`.

Pozn.: free web service na Renderu po nečinnosti usíná (první požadavek trvá déle) a free
databáze má omezenou životnost – pro ostrý provoz zvolte placený plán databáze.

## Reorganizace – jak funguje

Modul `src/reorg.js`. Celý měsíc se řeší jako **min-cost max-flow**:

```
S → kurýr        (j-tá směna kurýra: kapacita 1, cena ~ ((j−1)/cíl)², cíl = min(navolené, kýžené))
kurýr → (kurýr, den)          kapacita 1   (max 1 směna denně, jen dny s preferencí)
(kurýr, den) → slot(den, typ)  jen typy s K ≤ K preference (nikdy upgrade), cena = penalizace změny
slot(den, typ) → T            kapacita = garance
```

Successive shortest paths (Dijkstra s potenciály) najde maximální tok (= maximální pokrytí
garancí) s minimální cenou. Cena j-té směny kurýra roste s kvadrátem jeho poměru
(j−1)/cíl před přidělením, takže sporné místo vždy dostane kurýr s nižším poměrem
(max-min férovost), při shodě kurýr s menším cílem; penalizace downgradů jsou řádově menší (férovost má přednost)
a preferují menší skok v K a podobný čas nástupu. Nakonec lokální výměny v rámci dne
vyrovnají počty downgradů mezi kurýry. Výsledek je deterministický; 100 kurýrů × 31 dní
se spočítá za zlomek sekundy.

## API (přehled)

- `POST /api/login` `{type:"admin",username,password}` / `{type:"courier",name,code}`, `POST /api/logout`, `GET /api/me`
- `GET /api/month/:YYYY-MM` – data měsíce (kurýr vidí jen agregace + své volby)
- Kurýr: `PUT /api/my/pref` `{month,day,shiftTypeId|null}`, `PUT /api/my/desired` `{month,count|null}`
- Admin (`/api/admin/...`): `shift-types` (GET/POST/PATCH/DELETE, K 1–5), `caps/:ym` (GET → `daily` = počet směn denně; PUT po dnech
  pro každý typ), `caps/:ym/generate` (POST `{daily:{typeId:n}}` – všechny dny stejně), `couriers` (GET/POST `{name,code}`/PATCH `{name?,code?,active?}`/DELETE), `reorg/:ym` (POST),
  `reorg/:ym/publish` (POST), `assignments/:ym` (PUT), `settings` (GET), `settings/override` (PUT), `password` (POST)
- `GET /healthz`

## Přechod databáze na Neon (trvale zdarma)
1. Na neon.tech vytvoř projekt (region Frankfurt) a zkopíruj connection string (`postgresql://…?sslmode=require`).
2. V Renderu → služba `lamide-smeny` → Environment nastav `DATABASE_URL` na tento connection string a ulož.
3. Při startu aplikace se data ze staré Render databáze (`MIGRATE_FROM_URL`) jednorázově zkopírují do Neonu, pokud je Neon prázdný.
4. Po ověření lze Render databázi `lamide-smeny-db` smazat a `MIGRATE_FROM_URL` odstranit z `render.yaml`.
