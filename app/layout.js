import "./globals.css";

export const metadata = {
  title: "Ludo Crown v4.0 — Super Admin Command Center",
  description: "Real-Time Cloud Synced Super Admin Panel for Ludo Crown Native Android App"
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body className="antialiased font-sans">{children}</body>
    </html>
  );
}
