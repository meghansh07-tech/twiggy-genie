import "./globals.css";
import type { Metadata, Viewport } from "next";
export const metadata: Metadata = { title: "Twiggy Genie", description: "Order food by chatting. Safe for your diet and allergens, every time." };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0F5C45" };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500..800&family=Hanken+Grotesk:wght@400;500;600&display=swap" rel="stylesheet" />
      </head>
      <body>{children}</body>
    </html>
  );
}
