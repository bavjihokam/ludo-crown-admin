import "./globals.css";

export const metadata = {
  title: "Ludo Crown v7.4 — Royal Super Admin Command Center",
  description: "Real-Time Cloud Synced Super Admin Panel & RMG Control Suite for Ludo Crown Native Android App"
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className="dark">
      <body className="antialiased font-sans selection:bg-yellow-400/30 selection:text-yellow-200">{children}</body>
    </html>
  );
}
