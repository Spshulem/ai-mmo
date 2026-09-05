# Earned-item auction adapter

`Player:SubmitOwnedAuction(auctioneer, item, bidCopper, buyoutCopper)` is an opt-in native Lua method. It has no automatic caller. `AiMmo.OwnedAuctionEnabled` defaults to false; enable it only for a controlled trial.

The method accepts an entire owned trade-goods stack in inventory, requires a living bot outside combat/instances with a nearby, spawned auctioneer, and rejects active quest requirements. Prices must satisfy `0 < bid <= buyout <= 10000` copper. The deposit must be at most 1000 copper and leave at least 100 copper on the character. The normal server auction handler charges the deposit and moves the existing item into a 12-hour listing.

`false` means adapter preflight failed. `true` means the native handler was invoked; it is not proof of a committed listing or sale. Never retry merely because a database receipt is delayed. Before a trial, record item GUID, owner, full stack count, and money privately. Verify the auction row, inventory removal, owner/count, and deposit delta before considering submission accepted. Later verify actual sale/mail settlement rather than inferring a sale from a missing listing.

The first runtime trial must select one disposable earned stack after checking profession/reagent needs, cap attempts persistently, and use current actor references on the world thread. Do not expose arbitrary script execution or item selection to generated dialogue. No stock or currency is generated. Listing, purchase, expiration, and recovery remain separate acceptance tests.
