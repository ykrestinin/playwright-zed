import type { Page } from '@playwright/test';

// Watch: save this file and every watched test runs again. Changing a product also breaks the
// snapshot in playground.spec.ts, which "Update snapshots" then rewrites.
export const products = ['Apples', 'Bread', 'Cheese'];

/** A small order form, set without a server, so the playground needs no network. */
export async function openShop(page: Page): Promise<void> {
  await page.setContent(`
    <h1>Shop</h1>
    <form onsubmit="event.preventDefault(); document.querySelector('[role=status]').textContent = 'Ordered for ' + this.customer.value">
      <label>Name <input name="customer" placeholder="Your name"></label>
      <label><input type="checkbox" name="gift"> Gift wrap</label>
      <button>Order</button>
      <button type="reset">Clear</button>
    </form>
    <ul>${products.map((name) => `<li><span>${name}</span> <button>Add</button></li>`).join('')}</ul>
    <p role="status" data-testid="status"></p>
  `);
}
