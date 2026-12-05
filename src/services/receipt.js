const cents = (x) => Math.round(x * 100) / 100;

/** Receipt arithmetic. Each line has a price (before discount) and an optional discount of its own (amount or percent).
 *  The receipt may also have a discount: it lowers what you pay in total, but not the price of any item,
 *  because such discounts are usually one-off and the products themselves cost the same as before.
 *  A line's `net` is its price after its own discount only, and is what price statistics are based on. */
class ReceiptCalc {
    static discount(base, type, value) {
        const v = Number(value);
        if (!type || !(v > 0)) return 0;
        if (type !== 'amount' && type !== 'percent')
            throw new Error('A discount is an amount or a percentage');
        if (type === 'percent' && v > 100) throw new Error('A discount cannot be more than 100 %');
        return Math.min(base, type === 'percent' ? (base * v) / 100 : v);
    }

    /** lines: [{price, disc_type, disc_value}], receipt: {disc_type, disc_value} */
    static compute(lines, receipt = {}) {
        const parts = lines.map((l) => {
            const gross = Number(l.price);
            if (l.price === '' || l.price == null || !(gross >= 0))
                throw new Error('Every item needs a price');
            const lineDiscount = this.discount(gross, l.disc_type, l.disc_value);
            return { gross, lineDiscount, net: cents(gross - lineDiscount) };
        });
        const sub = cents(parts.reduce((s, p) => s + p.net, 0)),
            receiptDiscount = cents(this.discount(sub, receipt.disc_type, receipt.disc_value));
        return {
            lines: parts,
            gross: cents(parts.reduce((s, p) => s + p.gross, 0)),
            lineDiscounts: cents(parts.reduce((s, p) => s + p.lineDiscount, 0)),
            receiptDiscount,
            total: cents(sub - receiptDiscount),
        };
    }
}
module.exports = { ReceiptCalc };
