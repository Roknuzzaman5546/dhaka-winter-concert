import "./globals.css";
import Nav from "@/components/Nav";
import SessionRefresh from "@/components/SessionRefresh";

export const metadata = {
  title: "Dhaka Winter Concert",
  description: "Book seats for the Dhaka Winter Concert.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">
        <SessionRefresh />
        <Nav />
        <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
      </body>
    </html>
  );
}
