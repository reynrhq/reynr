cask "reynr" do
  arch arm: "aarch64", intel: "x64"

  version "0.10.5"
  sha256 arm:   "44e8339b206fbde82221ee66338293899d9511e748fe6d13a0a454e22a8bdcb6",
         intel: "edf24a04f8fc5f13e633a4986923583e9518a77aa981ea8d9cb9196cf9e856f1"

  url "https://github.com/reynrhq/reynr/releases/download/v#{version}/Reynr_#{version}_#{arch}.dmg"
  name "Reynr"
  desc "Lightweight local workspace for running AI coding CLIs side by side without an IDE"
  homepage "https://github.com/reynrhq/reynr"

  livecheck do
    url :url
    strategy :github_latest
  end

  app "Reynr.app"

  zap trash: [
    "~/.reynr",
    "~/Library/Application Support/dev.aiden.reynr",
    "~/Library/Caches/dev.aiden.reynr",
    "~/Library/Preferences/dev.aiden.reynr.plist",
  ]
end
