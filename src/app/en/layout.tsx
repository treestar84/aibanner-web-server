import type { Metadata } from "next";
import "../globals.css";

export const metadata: Metadata = {
  title: "VibeNow | AI news and trends",
  description: "Explore AI news summaries, keyword rankings and original sources.",
  openGraph: {
    title: "VibeNow | AI news and trends",
    description: "Explore AI news summaries, keyword rankings and original sources.",
    type: "website",
  },
};

export default function EnglishLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-gray-950 text-gray-100 antialiased">
        {children}
      </body>
    </html>
  );
}
