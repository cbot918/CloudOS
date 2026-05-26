import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CloudOS — Auto Company",
  description: "Spec → Build → Deploy → Observe",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-gray-950 text-gray-100 min-h-screen font-mono">
        <header className="border-b border-gray-800 px-6 py-3 flex items-center gap-3">
          <span className="text-blue-400 font-bold text-lg">CloudOS</span>
          <span className="text-gray-500 text-sm">Auto-Company POC</span>
        </header>
        <main className="max-w-5xl mx-auto px-6 py-8">{children}</main>
      </body>
    </html>
  );
}
