import express from "express";
import { LibraryError, LibraryRepository } from "./libraryRepository";

export function libraryRoutes(repository = new LibraryRepository(process.cwd())) {
  const router = express.Router();
  void repository.warmDeliveryImages().catch(err => console.warn("Acervo: falha ao preparar referências", err));
  const endpoint = (work: (req: express.Request) => Promise<unknown>): express.RequestHandler => (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    work(req).then(value => res.json(value)).catch((err: any) => res.status(err instanceof LibraryError ? err.status : 500).json({ error: err.message || "Não foi possível acessar o acervo." }));
  };
  router.get("/", endpoint(() => repository.read()));
  router.post("/images", endpoint(req => repository.uploadImage(req.body.dataUrl)));
  router.get("/images/:name", endpoint(req => repository.image(`media/${req.params.name}`)));
  router.get("/generation/:id/:name", endpoint(req => repository.delivery(String(req.params.id), `media/${req.params.name}`)));
  router.post("/initialize", endpoint(req => repository.initialize(req.body.styles)));
  router.post("/settings", endpoint(req => repository.configure(req.body.globalRoot, req.body.author)));
  router.post("/entries", endpoint(req => repository.save(req.body.entry, req.body.expectedRevision)));
  router.post("/remove-local", endpoint(req => repository.removeLocal(req.body.id, req.body.expectedRevision)));
  router.post("/preview", endpoint(req => repository.preview(req.body.direction)));
  router.post("/apply", endpoint(req => repository.apply(req.body.token, req.body.ids)));
  router.post("/publish-new", endpoint(req => repository.publishNew(req.body.ids)));
  return router;
}
