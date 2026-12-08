import { createClientFromRequest } from "npm:@base44/sdk";
import { createRemoteJWKSet, jwtVerify } from "npm:jose";

const FIREBASE_PROJECT_ID = "photo-editor-rz";
const FIREBASE_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"),
);
const MAX_RECIPE_JSON_BYTES = 128_000;

function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

async function verifyFirebaseUid(token: unknown): Promise<string> {
  if (typeof token !== "string" || token.length < 100 || token.length > 12_000) {
    throw new Error("Unauthorized");
  }
  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: FIREBASE_ISSUER,
      audience: FIREBASE_PROJECT_ID,
      algorithms: ["RS256"],
    });
    payload = verified.payload;
  } catch {
    throw new Error("Unauthorized");
  }
  if (typeof payload.sub !== "string" || payload.sub.length < 1 || payload.sub.length > 128) {
    throw new Error("Unauthorized");
  }
  return payload.sub;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const body = await req.json();
    const ownerFirebaseUid = await verifyFirebaseUid(body?.firebaseIdToken);
    const base44 = createClientFromRequest(req);
    const entities = base44.asServiceRole.entities;

    if (body.action === "listRecipes") {
      const recipes = await entities.StyleRecipe.filter(
        { owner_firebase_uid: ownerFirebaseUid },
        "-updated_date",
        200,
        0,
      );
      return json({
        recipes: recipes.map((recipe: Record<string, unknown>) => ({
          local_recipe_id: recipe.local_recipe_id,
          recipe_json: recipe.recipe_json,
          recipe_name: recipe.recipe_name,
          updated_at_local: recipe.updated_at_local,
        })),
      });
    }

    if (body.action === "upsertRecipe") {
      const recipe = body.recipe;
      if (!recipe || typeof recipe !== "object") return json({ error: "Recipe is required" }, 400);
      const localRecipeId = typeof recipe.local_recipe_id === "string" ? recipe.local_recipe_id : "";
      const recipeName = typeof recipe.recipe_name === "string" ? recipe.recipe_name.trim() : "";
      const recipeJson = typeof recipe.recipe_json === "string" ? recipe.recipe_json : "";
      if (!localRecipeId || localRecipeId.length > 128 || !recipeName || recipeName.length > 120) {
        return json({ error: "Recipe identity or name is invalid" }, 400);
      }
      if (!recipeJson || new TextEncoder().encode(recipeJson).byteLength > MAX_RECIPE_JSON_BYTES) {
        return json({ error: "Recipe data exceeds the allowed size" }, 413);
      }
      let parsed: unknown;
      try { parsed = JSON.parse(recipeJson); } catch { return json({ error: "Recipe JSON is invalid" }, 400); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return json({ error: "Recipe JSON must be an object" }, 400);
      }

      const data = {
        owner_firebase_uid: ownerFirebaseUid,
        local_recipe_id: localRecipeId,
        recipe_name: recipeName,
        category: typeof recipe.category === "string" ? recipe.category.slice(0, 64) : "custom",
        description: typeof recipe.description === "string" ? recipe.description.slice(0, 500) : "",
        recipe_json: recipeJson,
        schema_version: 1,
        updated_at_local: typeof recipe.updated_at_local === "string" ? recipe.updated_at_local : new Date().toISOString(),
      };
      const existing = await entities.StyleRecipe.filter(
        { owner_firebase_uid: ownerFirebaseUid, local_recipe_id: localRecipeId },
        "-updated_date",
        1,
        0,
      );
      const saved = existing.length
        ? await entities.StyleRecipe.update(existing[0].id, data)
        : await entities.StyleRecipe.create(data);
      return json({ success: true, local_recipe_id: saved.local_recipe_id });
    }

    if (body.action === "deleteRecipe") {
      const localRecipeId = typeof body.localRecipeId === "string" ? body.localRecipeId : "";
      if (!localRecipeId || localRecipeId.length > 128) return json({ error: "Recipe ID is invalid" }, 400);
      const existing = await entities.StyleRecipe.filter(
        { owner_firebase_uid: ownerFirebaseUid, local_recipe_id: localRecipeId },
        "-updated_date",
        1,
        0,
      );
      if (existing.length) await entities.StyleRecipe.delete(existing[0].id);
      return json({ success: true });
    }

    return json({ error: "Unsupported sync action" }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Request failed";
    if (message === "Unauthorized" || message.toLowerCase().includes("jwt")) {
      return json({ error: "A valid Firebase session is required" }, 401);
    }
    console.error("studio-sync failed:", message);
    return json({ error: "Cloud sync could not be completed" }, 500);
  }
});
