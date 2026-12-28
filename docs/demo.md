# Demo walkthrough

About ten minutes, using the seeded Northline Studio. Sign in as `owner@northline.example` with the password `clientflow-demo`. All money is simulated and no email leaves the server.

To start from a clean state: `npm run db:reset`.

## 1. A new enquiry

1. **Enquiries > New enquiry.** Add a wedding: a name, an `@example.com` email, an event date a few weeks out. It lands in **New**.
2. Switch to **Board** and drag the card to **Contacted**. Without a mouse, use the card's **Move to** select; the board also supports space and arrow keys.
3. Open the enquiry. The timeline shows the stage change with who made it.

## 2. A quote with tax and a deposit

1. **Create quote**, start blank, then **Add item > Custom line**: "Wedding coverage", $2,400.
2. Set the deposit to 30%. The live preview shows $2,400.00 total, $218.18 GST included, a $720.00 deposit and a $1,680.00 balance. Those numbers come from the server; the browser only sends line items.
3. **Save draft**, then **Send** with a valid-until date. The result dialog gives the client portal link. The email is under **Automations > Outbox**.

## 3. The client accepts

1. Open the portal link in a private window. It is the client's view: the proposal in the studio's branding, readable on a phone.
2. Type a name, tick the confirmation and **Accept proposal**. Accepting again, or accepting an older version, is refused.

## 4. Booking, with a clash

1. Back in the studio, open the quote and **Convert to booking**.
2. Pick **Collingwood studio** at the time of the Haddad session (it is on the Today page). The drawer names the clash and will not book.
3. Pick **Mara Ellison** on the event date instead and **Book and issue invoices**. The enquiry is now **Booked**, with a deposit and a balance invoice and reminders scheduled.

## 5. Payments that misbehave

1. In the portal, **Pay $720.00**. This opens the payment simulator, which stands in for a hosted checkout.
2. Choose **Deliver the success event three times**. The webhook log on that page shows three signed deliveries. The invoice gets one payment, not three.
3. Pay the balance and choose **Card declined**: the invoice stays unpaid and the portal says so.
4. Pay it again and choose **Deliver events out of order**. A stale "failed" event arrives after the success, and the invoice stays paid.

## 6. Reminders on a demo clock

1. **Settings > System > Move forward**. Each jump runs the jobs that came due.
2. **Automations > Reminders** shows what was sent and when, and the outbox has the emails.
3. **Reset to real time** when done.

## 7. Wrap up and reports

1. On the enquiry, **Mark project complete**.
2. **Reports** for the period: booked value, collected (with the simulated share shown separately), outstanding and overdue. The reconciliation panel checks every invoice's paid amount against the payments ledger.
3. Export the invoices CSV and open it: values that start with `=` or `+` are escaped so a spreadsheet will not run them.

## Other accounts

- `staff@northline.example` can run the workflow but cannot change studio settings, team or services.
- `viewer@northline.example` can see everything and change nothing. The API refuses writes even when the interface is bypassed.
- `owner@harbourpine.example` signs in to a second studio, Harbour & Pine Events (NZD), with its own data. Nothing from Northline is visible there.
