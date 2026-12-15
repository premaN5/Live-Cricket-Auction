# Live Cricket Auction

A real-time IPL-style player auction for **180 players** and **10 franchises**. The admin only sets things up and presses Start. After that the auction runs itself: timers, going once/twice, SOLD or UNSOLD, the next player and the accelerated round.

## Run it

```bash
npm install
npm start
```

Open **http://localhost:3000**. Default admin password is `admin123`. To change it:

```bash
ADMIN_PASSWORD=mysecret npm start        # Mac/Linux
set ADMIN_PASSWORD=mysecret && npm start # Windows cmd
```

Others on the same Wi-Fi open `http://<your-computer-IP>:3000`. For people over the internet, host it on any Node host (Render, Railway, Fly.io); it is a single process.

## What the admin does

1. **Login → Admin** (password above).
2. **Setup screen**
   - *Rules*: purse, squad min/max, overseas limit, timers, auto/manual mode (saved as you type).
   - *Base prices*: fix the base price for **all 180 players**. Use the dropdown per player, filter + "Apply" for groups (for example the whole Marquee set at ₹2 Cr), or "Fill unset with suggested" (suggestions come from each player's rating).
   - *Team PINs*: give each franchise owner their PIN.
   - **Start auction** unlocks only when every one of the 180 base prices is fixed. Prices are locked once the auction starts.
3. That's it. Pause, Sell now, Undo and "Next player now" exist for emergencies only.

## What happens automatically

- A countdown, then the first player comes to the block at the admin-fixed base price.
- The first bid takes the base price; every bid after that adds the IPL increment and resets the timer.
- Automatic **"Going once…" / "Going twice…"** in the last seconds.
- When the timer ends: **highest bidder wins** and the player is **SOLD** (purse, squad and overseas count update instantly), or **UNSOLD** if there were no bids.
- Result stays on screen for a few seconds, with a SOLD stamp, franchise banner and confetti. Then the **next player starts by itself**.
- The **Sold List** tab updates live: each player, the franchise that bought him, the price (and base price), team filters, total spent, most expensive buy, plus the unsold list.
- When the pool is empty, unsold players come back in one **automatic accelerated round**; then the auction **ends by itself** (it also ends early if every squad is full).

## IPL rules built in

- Increments: up to ₹1 Cr +5 L · ₹1–2 Cr +10 L · ₹2–5 Cr +20 L · above ₹5 Cr +25 L
- You can't outbid yourself; if two owners click at the same instant, the second is told the price moved
- Purse check, plus money for the minimum squad (at ₹20 L each) is held back
- Max squad size and max overseas players enforced
- Defaults: ₹100 Cr purse, 12–18 players, 6 overseas (there's also a "Full IPL" preset: 120 Cr, 18–25, 8 overseas). With only 180 players in the pool, 18 per team would need every single player to sell, so the standard preset is more practical.

## Other features

- Team owners bid with one big button; viewers just watch (no login)
- **Bot bidders** (admin toggle) bid for franchises with no owner online, handy for demos
- Admin can bid on behalf of any team
- State is saved to `state.json`, so a restart doesn't lose the auction

## Customize

Edit `data.js` to change players (name, role, country, rating, set) and the franchises. Ratings are illustrative sample data.

## 📸 Project Screenshots

![Home Page](screenshots/admin_login.png)

![Live Auction](screenshots/homepage.png)

![Player Management](screenshots/player.png)

![Team Dashboard](screenshots/player_sold.png)
