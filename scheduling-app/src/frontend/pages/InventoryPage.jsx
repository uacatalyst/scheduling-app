// Inventory. Shown to managers and employees alike. Just the page shell for now;
// what it tracks is still to be decided.
export default function InventoryPage() {
  return (
    <div>
      {/* Title centred, on a phone and on desktop. */}
      <div className="flex flex-wrap items-center justify-center gap-3 p-4 sm:p-5 rounded-md mb-6 border glass-surface"
        style={{ borderColor: 'var(--color-border)' }}>
        <h2 className="text-xl font-bold" style={{ color: 'var(--color-text)' }}>Inventory</h2>
      </div>
    </div>
  );
}
