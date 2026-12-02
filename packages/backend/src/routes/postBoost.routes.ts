import { Router, type RequestHandler } from 'express';

const router = Router();
const notFound: RequestHandler = (_req, res) => {
  res.status(404).json({ message: 'Not found' });
};

// Retired paid promotion endpoints. The legacy repost aliases live in the feed and posts routers.
router.get('/:postId/boost', notFound);
router.post('/:postId/boost/contributions', notFound);
router.delete('/boost/contributions/:id', notFound);

export default router;
