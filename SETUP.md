# Our Plate: setup guide

Our Plate is a free meal planner and food log for the two of you. It has three parts:

| Part | Where it runs | Cost |
|---|---|---|
| The app (the screens you tap) | GitHub Pages | Free |
| Shared data, Gmail import, HelloFresh nutrition | Google Apps Script, in your own Google account | Free |
| Apple Watch activity | The Shortcuts app on each iPhone | Free |

Your food logs and weights are never stored on GitHub. GitHub only holds the app's code. The data lives in one file in your Google Drive, and only someone with your key can read or change it.

Set it up in this order. It takes about 20 minutes.

---

## 1. Google backend (Gmail + shared data)

Use the Gmail account that gets the HelloFresh emails.

1. Go to **script.google.com** and click **New project**. Name it **Our Plate**.
2. Delete the sample code, then paste in everything from `backend/Code.gs`. Click **Save** (💾).
3. In the function menu at the top, choose **setup**, then click **Run**.
   - Google asks you to approve access to Gmail, Drive and outside websites. Click **Advanced → Go to Our Plate (unsafe) → Allow**. The "unsafe" warning appears because you wrote this script yourself and Google hasn't reviewed it.
4. Open **Execution log** at the bottom and copy the **app key** it printed. Keep it somewhere safe, like your password manager.
5. Click **Deploy → New deployment**, click the gear ⚙, and choose **Web app**.
   - *Execute as:* **Me**
   - *Who has access:* **Anyone**. This lets your phones reach the script. Nothing works without the key, so this is safe.
   - Click **Deploy** and copy the **Web app URL**. It ends in `/exec`.
6. Optional check: choose **debugHelloFreshEmails** and click **Run**. The log lists your recent "Your next HelloFresh box is locked in" emails, the delivery date and the meal names it found in each.

> If you change `Code.gs` later, publish the change with **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**. That keeps the same URL.

## 2. Put the app online (GitHub Pages)

1. On github.com, click **New repository** and name it `our-plate`. Make it **Public**, which free GitHub Pages requires. Only the code is public, never your data.
2. Click **uploading an existing file** and drag in everything from this folder except `backend` and `serve.js`: `index.html`, `app.js`, `foods.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, `icon.svg`, `icon-180.png`, `icon-512.png`. Click **Commit**.
3. Go to **Settings → Pages**. Under *Build and deployment*, choose **Deploy from a branch**, then **main** and **/ (root)**, and click **Save**.
4. After a minute, your app is live at `https://YOUR-GITHUB-NAME.github.io/our-plate/`.

## 3. Set up each phone

On **both** iPhones:

1. Open the app link in **Safari**, tap **Share → Add to Home Screen**.
2. Open the app and go to **Settings**:
   - **This phone belongs to:** pick the person.
   - **Sync & Gmail:** paste the Web app URL and the key, then tap **Save & test**. A "Synced" message means it worked.
3. On your partner's phone, tap **Edit** on their profile, fill in their details, then tap **Estimate from stats → Use these numbers** (or enter targets they already have).

## 4. Apple Watch → Our Plate (iPhone Shortcut)

Apple doesn't let websites read Health data directly. A Shortcut on each iPhone reads the day's totals and sends them to your Google script. Do this on **each** phone and use that person's **watch code**: `me` or `partner`, shown under Settings in the app.

1. Open **Shortcuts → Automation → + → Time of Day**. Choose **11:30 PM, Daily**, select **Run Immediately**, then **Next → New Blank Automation**.
2. Add these actions in order:
   1. **Find Health Samples** where *Type* is **Steps** and *Start Date* is **Today**.
   2. **Calculate Statistics**: **Sum** of *Health Samples*. Then **Set Variable** named `Steps`.
   3. **Find Health Samples** where *Type* is **Active Energy** and *Start Date* is **Today**.
   4. **Calculate Statistics**: **Sum**. Then **Set Variable** named `ActiveCal`.
   5. **Find Health Samples** where *Type* is **Exercise Minutes** (it may be called *Exercise Time*) and *Start Date* is **Today**.
   6. **Calculate Statistics**: **Sum**. Then **Set Variable** named `ExerciseMin`.
   7. **Date** (Current Date) → **Format Date**: *Custom*, format `yyyy-MM-dd`. Then **Set Variable** named `Day`.
   8. **Get Contents of URL**:
      - URL: your Web app URL
      - Method: **POST**
      - Request Body: **JSON**, with these fields:
        | Key | Type | Value |
        |---|---|---|
        | `key` | Text | your app key |
        | `action` | Text | `activity` |
        | `person` | Text | `me` (or `partner` on your partner's phone) |
        | `date` | Text | variable `Day` |
        | `steps` | Text | variable `Steps` |
        | `activeCal` | Text | variable `ActiveCal` |
        | `exerciseMin` | Text | variable `ExerciseMin` |
        | `workouts` | Text | optional: type "Strength" on lifting days, or leave it out |
3. Tap the ▶︎ button once to test it. In the app, **Today → Activity** should now show "from Apple Watch".

You can also save the same steps as a normal shortcut and tap it any time to send an update during the day.

**Sleep and strength days** are quickest to enter in the app (Today → Activity). It has a sleep box and a "Strength training today" checkbox, and Progress counts your strength days for the week.

---

## How to use it week to week

1. **When HelloFresh confirms your box** (the "Your next HelloFresh box is locked in" email), the app adds the meals by name the next morning, or right away if you tap **Week → Check Gmail now**. The first time a meal shows up, tap it, then **Edit nutrition / details → Find it on HelloFresh**, copy the recipe's link, paste it in and tap **Get nutrition**. The app keeps it, so that meal fills in automatically next time.
2. **Week tab:** tap each HelloFresh meal and pick a night. Fill the other nights with your own dinners or "eating out". Each of you gets a suggested portion based on your own calorie targets, and you can change it.
3. **Today tab:** shows what's left for breakfast and lunch after tonight's dinner, and suggests combinations from your own recipes, sized to fit. Tap **Log** to add one, or **+ Add food** to log anything ("toast", "latte", a barcode number).
4. **Recipes tab:** add your go-to breakfasts and lunches. Build them from ingredients and the app does the math, or type in the nutrition directly.
5. **Progress tab:** log weigh-ins and see your 7-day averages for calories, protein, steps, sleep and strength days.

## Testing on this computer

From this folder, run `node serve.js` and open http://localhost:5173.
